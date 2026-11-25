import Stripe from 'stripe'
import { prisma } from '../../common/prisma'
import { stripe } from '../../common/stripe'
import logger from '../../common/logger'
import emailService from '../email/service'
import orderService from '../orders/service'
import { Currency, Prisma } from '../../../prisma/generated/prisma/client'

class OutOfStockError extends Error {}

function toCurrency(value: string | null | undefined): Currency {
  const upper = (value ?? '').toUpperCase()
  if (upper in Currency) return upper as Currency
  throw new Error(`Unsupported currency: ${value}`)
}

async function handleSuccessfulCheckout(sessionId: string) {
   const existing = await prisma.order.findUnique({ where: { stripeSessionId: sessionId } })
  if (existing && existing.status !== 'PENDING') {
    logger.info({ sessionId, status: existing.status }, 'Order already processed for this session, skipping')
    return existing
  }

  const session = await stripe.checkout.sessions.retrieve(sessionId, {
    expand: ['line_items.data.price'],
  })

  if (session.payment_status !== 'paid') {
    logger.warn({ sessionId, status: session.payment_status }, 'Session not paid yet, skipping')
    return null
  }

    if (existing) return confirmReservedOrder(existing.id, session)

  const auth0Id = session.client_reference_id
  if (!auth0Id) throw new Error(`Session ${sessionId} has no client_reference_id`)

  const user = (await prisma.user.findUnique({ where: { auth0Id } })) ?? (await createUserFromSession(auth0Id, session))

  const lineItems = session.line_items?.data ?? []
  const priceIds = lineItems
    .map((li) => (typeof li.price === 'string' ? li.price : li.price?.id))
    .filter((id): id is string => Boolean(id))

  const products = await prisma.product.findMany({ where: { stripePriceId: { in: priceIds } } })
  const productByPriceId = new Map(products.map((p) => [p.stripePriceId, p]))

  const items = lineItems.map((li) => {
    const priceId = typeof li.price === 'string' ? li.price : li.price?.id
    const product = priceId ? productByPriceId.get(priceId) : undefined
    if (!product) throw new Error(`No product found for price ${priceId}`)
    return {
      productId: product.id,
      name: product.name,
      quantity: li.quantity ?? 1,
      priceCents:
        li.price && typeof li.price !== 'string' ? li.price.unit_amount ?? product.priceCents : product.priceCents,
      currency: toCurrency(li.currency),
    }
  })

  const orderData = {
    userId: user.id,
    stripeSessionId: session.id,
    totalCents: session.amount_total ?? 0,
    currency: toCurrency(session.currency),
    email: session.customer_details?.email ?? user.email,
    shippingAddress: formatAddress(session.collected_information?.shipping_details?.address),
    orderItems: { create: items },
  }

  try {
    const order = await prisma.$transaction(async (tx) => {
      for (const item of items) {
        const result = await tx.product.updateMany({
          where: { id: item.productId, stock: { gte: item.quantity } },
          data: { stock: { decrement: item.quantity } },
        })
        if (result.count === 0) throw new OutOfStockError(item.productId)
      }

      return tx.order.create({
        data: { ...orderData, status: 'PAID', confirmationEmailSentAt: null },
        include: { orderItems: true },
      })
    })

    void emailService.sendOrderConfirmationEmail(order, order.email ?? user.email)

    return order
  } catch (err) {
    if (!(err instanceof OutOfStockError)) throw err

    logger.warn({ sessionId, productId: err.message }, 'Out of stock after payment, refunding')

    const refund = await orderService.refundCheckoutSession(session.id, {
      idempotencyKey: `refund-out-of-stock-${session.id}`,
      metadata: { stripeSessionId: session.id, reason: 'out_of_stock' },
    })

    const cancelledOrder = await prisma.order.create({
      data: { ...orderData, status: 'CANCELLED', stripeRefundId: refund.id, cancelledAt: new Date() },
      include: { orderItems: true },
    })

    void emailService.sendOrderCancelledEmail(cancelledOrder.id)
    logger.info({ orderId: cancelledOrder.id, refundId: refund.id }, 'Out-of-stock order cancelled and refunded')

    return cancelledOrder
  }
}

async function createUserFromSession(auth0Id: string, session: Stripe.Checkout.Session) {
  const email = session.customer_details?.email ?? session.customer_email
  if (!email) throw new Error(`Session ${session.id} has no email to create user ${auth0Id}`)

  logger.warn({ auth0Id, sessionId: session.id }, 'User not found for paid checkout, creating from Stripe email')
  try {
    return await prisma.user.create({ data: { auth0Id, email } })
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return prisma.user.findUniqueOrThrow({ where: { auth0Id } })
    }
    throw err
  }
}


async function confirmReservedOrder(orderId: string, session: Stripe.Checkout.Session) {
  const email = session.customer_details?.email
  const result = await prisma.order.updateMany({
    where: { id: orderId, status: 'PENDING' },
    data: {
      status: 'PAID',
      totalCents: session.amount_total ?? 0,
      shippingAddress: formatAddress(session.collected_information?.shipping_details?.address),
      confirmationEmailSentAt: null,
      ...(email ? { email } : {}),
    },
  })
  if (result.count === 0) {
    logger.info({ sessionId: session.id }, 'Reserved order already confirmed, skipping')
    return null
  }

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { orderItems: true, user: { select: { email: true } } },
  })
  if (order) void emailService.sendOrderConfirmationEmail(order, order.email ?? order.user.email)

  logger.info({ orderId, sessionId: session.id }, 'Reserved order paid')
  return order
}


async function releaseReservation(sessionId: string) {
  const order = await prisma.order.findUnique({
    where: { stripeSessionId: sessionId },
    select: { id: true, status: true, orderItems: { select: { productId: true, quantity: true } } },
  })
  if (!order || order.status !== 'PENDING') {
    logger.info({ sessionId, status: order?.status }, 'No reserved order to release, skipping')
    return false
  }

  const released = await prisma.$transaction(async (tx) => {
    const result = await tx.order.updateMany({
      where: { id: order.id, status: 'PENDING' },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
    })
    if (result.count === 0) return false 

    for (const item of order.orderItems) {
      await tx.product.updateMany({
        where: { id: item.productId },
        data: { stock: { increment: item.quantity } },
      })
    }
    return true
  })

  if (released) logger.info({ orderId: order.id, sessionId }, 'Reservation released, stock restored')
  return released
}

function formatAddress(address: Stripe.Address | null | undefined): string | null {
  if (!address) return null
  return [address.line1, address.line2, address.postal_code, address.city, address.state, address.country]
    .filter(Boolean)
    .join(', ')
}

export default { handleSuccessfulCheckout, releaseReservation }
