import Stripe from 'stripe'
import { prisma } from '../../common/prisma'
import { stripe } from '../../common/stripe'
import logger from '../../common/logger'
import emailService from '../email/service'
import orderService from '../orders/service'
import { Currency, Prisma } from '../../../prisma/generated/prisma/client'
import { env } from '../../common/env'

class OutOfStockError extends Error {}

export class CheckoutError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export type CheckoutItem = { productId: string; quantity: number }

export const MAX_QUANTITY_PER_PRODUCT = 20
const CHECKOUT_EXPIRES_IN_SECONDS = 30 * 60
const ALLOWED_SHIPPING_COUNTRIES: Stripe.Checkout.SessionCreateParams.ShippingAddressCollection.AllowedCountry[] = [
  'TR',
  'DE',
  'NL',
  'FR',
  'GB',
  'US',
]

function toCurrency(value: string | null | undefined): Currency {
  const upper = (value ?? '').toUpperCase()
  if (upper in Currency) return upper as Currency
  throw new Error(`Unsupported currency: ${value}`)
}

async function releaseOpenCheckouts(userId: string) {
  const pendingOrders = await prisma.order.findMany({
    where: { userId, status: 'PENDING' },
    select: { stripeSessionId: true },
  })

  for (const { stripeSessionId } of pendingOrders) {
    const session = await stripe.checkout.sessions.retrieve(stripeSessionId)
    if (session.status === 'complete') continue
    if (session.status === 'open') await stripe.checkout.sessions.expire(stripeSessionId)
    await releaseReservation(stripeSessionId)
  }
}

async function createCheckoutSession(user: { id: string; auth0Id: string; email: string }, cartItems: CheckoutItem[]) {
  const quantityByProductId = new Map<string, number>()
  for (const item of cartItems) {
    const productId = item.productId.toLowerCase()
    quantityByProductId.set(productId, (quantityByProductId.get(productId) ?? 0) + item.quantity)
  }
  const items = Array.from(quantityByProductId, ([productId, quantity]) => ({ productId, quantity }))

  if (items.some((item) => item.quantity > MAX_QUANTITY_PER_PRODUCT)) {
    throw new CheckoutError(400, `You can buy at most ${MAX_QUANTITY_PER_PRODUCT} of each product.`)
  }

  await releaseOpenCheckouts(user.id)

  const products = await prisma.product.findMany({
    where: { id: { in: items.map((i) => i.productId) }, isActive: true },
  })
  const productById = new Map(products.map((p) => [p.id, p]))

  const orderItems = items.map((item) => {
    const product = productById.get(item.productId)
    if (!product || !product.stripePriceId) {
      throw new CheckoutError(409, 'A product in your cart is no longer available.')
    }
    if (product.stock < item.quantity) {
      throw new CheckoutError(409, `Only ${product.stock} left in stock for "${product.name}".`)
    }
    return {
      productId: product.id,
      name: product.name,
      quantity: item.quantity,
      priceCents: product.priceCents,
      currency: product.currency,
      stripePriceId: product.stripePriceId,
    }
  })

  const currencies = new Set(orderItems.map((item) => item.currency))
  if (currencies.size > 1) throw new CheckoutError(400, 'All items must use the same currency.')

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: orderItems.map((item) => ({ price: item.stripePriceId, quantity: item.quantity })),
    client_reference_id: user.auth0Id,
    customer_email: user.email,
    shipping_address_collection: { allowed_countries: ALLOWED_SHIPPING_COUNTRIES },
    expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_EXPIRES_IN_SECONDS,
    success_url: `${env.FRONTEND_URL}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${env.FRONTEND_URL}/cart`,
  })

  try {
    await prisma.$transaction(async (tx) => {
      for (const item of orderItems) {
        const result = await tx.product.updateMany({
          where: { id: item.productId, stock: { gte: item.quantity } },
          data: { stock: { decrement: item.quantity } },
        })
        if (result.count === 0) throw new OutOfStockError(item.productId)
      }

      await tx.order.create({
        data: {
          userId: user.id,
          stripeSessionId: session.id,
          status: 'PENDING',
          totalCents: orderItems.reduce((sum, item) => sum + item.priceCents * item.quantity, 0),
          currency: orderItems[0].currency,
          email: user.email,
          orderItems: {
            create: orderItems.map(({ stripePriceId: _stripePriceId, ...item }) => item),
          },
        },
      })
    })
  } catch (err) {
    await stripe.checkout.sessions
      .expire(session.id)
      .catch((expireErr) =>
        logger.error({ err: expireErr, sessionId: session.id }, 'Could not expire checkout session'),
      )
    if (err instanceof OutOfStockError)
      throw new CheckoutError(409, 'Some items just went out of stock. Please review your cart.')
    throw err
  }

  logger.info({ userId: user.id, sessionId: session.id }, 'Checkout session created, stock reserved')
  return { url: session.url }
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

export default { createCheckoutSession, handleSuccessfulCheckout, releaseReservation }
