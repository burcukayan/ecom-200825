import { prisma } from '../../common/prisma'
import logger from '../../common/logger'
import { sendMail } from '../../common/mailer'
import { orderCancelledEmail, orderConfirmationEmail, orderShippedEmail, type EmailOrder } from './templates'

const emailOrderSelect = {
  id: true,
  totalCents: true,
  currency: true,
  shippingAddress: true,
  email: true,
  user: { select: { email: true } },
  orderItems: { select: { name: true, quantity: true, priceCents: true, currency: true } },
} as const

/**
 * Onay e-postasını gönderir ve sonucu siparişe yazar. Hata fırlatmaz.
 * Başarısızsa confirmationEmailSentAt null kalır ve retryFailedConfirmationEmails tekrar dener.
 */
async function sendOrderConfirmationEmail(order: EmailOrder, to: string) {
  const result = await sendMail({
    to,
    ...orderConfirmationEmail(order),
    // Resend bu anahtarı 24 saat hatırlar: tekrar denemede çift e-posta gitmez
    idempotencyKey: `order-confirmation/${order.id}`,
  })

  try {
    await prisma.order.update({
      where: { id: order.id },
      data: result.sent
        ? { confirmationEmailSentAt: new Date(), confirmationEmailError: null }
        : { confirmationEmailError: result.error },
    })
  } catch (err) {
    logger.error({ err, orderId: order.id }, 'Could not save confirmation email result')
  }
}

const CONFIRMATION_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000
const CONFIRMATION_RETRY_MIN_AGE_MS = 60 * 1000

async function retryFailedConfirmationEmails() {
  const now = Date.now()
  const orders = await prisma.order.findMany({
    where: {
      status: 'PAID',
      confirmationEmailSentAt: null,
      createdAt: {
        gte: new Date(now - CONFIRMATION_RETRY_WINDOW_MS),
        lte: new Date(now - CONFIRMATION_RETRY_MIN_AGE_MS),
      },
    },
    orderBy: { createdAt: 'asc' },
    take: 20,
    select: emailOrderSelect,
  })

  for (const order of orders) {
    await sendOrderConfirmationEmail(order, order.email ?? order.user.email)
  }
  if (orders.length > 0) logger.info({ count: orders.length }, 'Retried failed confirmation emails')
  return orders.length
}

async function sendOrderStatusEmail(
  orderId: string,
  kind: 'shipped' | 'cancelled',
  template: (order: EmailOrder) => { subject: string; html: string; text: string },
) {
  try {
    const order = await prisma.order.findUnique({ where: { id: orderId }, select: emailOrderSelect })
    if (!order) {
      logger.warn({ orderId, kind }, 'Order not found, status email skipped')
      return
    }

    await sendMail({
      to: order.email ?? order.user.email,
      ...template(order),
      idempotencyKey: `order-${kind}/${order.id}`,
    })
  } catch (err) {
    logger.error({ err, orderId, kind }, 'Could not prepare status email')
  }
}

const sendOrderShippedEmail = (orderId: string) => sendOrderStatusEmail(orderId, 'shipped', orderShippedEmail)
const sendOrderCancelledEmail = (orderId: string) => sendOrderStatusEmail(orderId, 'cancelled', orderCancelledEmail)

export default {
  sendOrderConfirmationEmail,
  sendOrderShippedEmail,
  sendOrderCancelledEmail,
  retryFailedConfirmationEmails,
}
