import supertest from 'supertest'
import app from '../../src/app'
import { prisma, resetPrismaMock } from '../helpers/prisma-mock'
import { endpointSecret, stripe } from '../helpers/stripe-mock'
import emailService from '../../src/services/email/service'

jest.mock('../../src/common/prisma', () => jest.requireActual('../helpers/prisma-mock'))
jest.mock('../../src/common/stripe', () => jest.requireActual('../helpers/stripe-mock'))
jest.mock('../../src/services/email/service', () => ({
  __esModule: true,
  default: {
    sendOrderConfirmationEmail: jest.fn(),
    sendOrderShippedEmail: jest.fn(),
    sendOrderCancelledEmail: jest.fn(),
  },
}))

const request = supertest(app)
const SESSION_ID = 'cs_test_1'
const ORDER_ID = '66f0c0ffee0000000000abcd'

const paidSession = {
  id: SESSION_ID,
  payment_status: 'paid',
  payment_intent: 'pi_1',
  client_reference_id: 'auth0|user1',
  amount_total: 2000,
  currency: 'eur',
  customer_details: { email: 'buyer@test.local' },
  collected_information: null,
  line_items: { data: [{ price: { id: 'price_1', unit_amount: 1000 }, quantity: 2, currency: 'eur' }] },
}

function sendEvent(type: string) {
  const payload = JSON.stringify({
    id: 'evt_1',
    object: 'event',
    type,
    data: { object: { id: SESSION_ID } },
  })
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: endpointSecret })
  return request
    .post('/webhook')
    .set('Content-Type', 'application/json')
     .set('stripe-signature', signature)
    .send(payload)
}

const sendCompletedEvent = () => sendEvent('checkout.session.completed')

beforeEach(() => {
  jest.resetAllMocks()
  resetPrismaMock()
  prisma.order.findUnique.mockResolvedValue(null)
  stripe.checkout.sessions.retrieve.mockResolvedValue(paidSession)
  prisma.user.findUnique.mockResolvedValue({ id: 'u1', email: 'buyer@test.local' })
  prisma.product.findMany.mockResolvedValue([{ id: 'p1', name: 'Mug', priceCents: 1000, stripePriceId: 'price_1' }])
})

describe('POST /webhook checkout.session.completed', () => {
  test('creates a paid order and sends the confirmation email when stock is available', async () => {
    prisma.product.updateMany.mockResolvedValue({ count: 1 })
    prisma.order.create.mockResolvedValue({ id: ORDER_ID, status: 'PAID', email: 'buyer@test.local' })

    const response = await sendCompletedEvent()

    expect(response.status).toBe(200)
    expect(prisma.order.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'PAID' }) }),
    )
    expect(emailService.sendOrderConfirmationEmail).toHaveBeenCalled()
    expect(stripe.refunds.create).not.toHaveBeenCalled()
  })

  test('refunds, saves a cancelled order and returns 200 when stock ran out after payment', async () => {
    prisma.product.updateMany.mockResolvedValue({ count: 0 })
    stripe.refunds.create.mockResolvedValue({ id: 're_1', status: 'succeeded' })
    prisma.order.create.mockResolvedValue({ id: ORDER_ID, status: 'CANCELLED' })

    const response = await sendCompletedEvent()

    expect(response.status).toBe(200)
    expect(stripe.refunds.create).toHaveBeenCalledWith(expect.objectContaining({ payment_intent: 'pi_1' }), {
      idempotencyKey: `refund-out-of-stock-${SESSION_ID}`,
    })
    expect(prisma.order.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'CANCELLED', stripeRefundId: 're_1', cancelledAt: expect.any(Date) }),
      }),
    )
    expect(emailService.sendOrderCancelledEmail).toHaveBeenCalledWith(ORDER_ID)
    expect(emailService.sendOrderConfirmationEmail).not.toHaveBeenCalled()
  })

  test('returns 500 so Stripe retries when the refund fails', async () => {
    prisma.product.updateMany.mockResolvedValue({ count: 0 })
    stripe.refunds.create.mockRejectedValue(new Error('Stripe is down'))

    const response = await sendCompletedEvent()

    expect(response.status).toBe(500)
    expect(prisma.order.create).not.toHaveBeenCalled()
  })

  test('does nothing when an order already exists for the session', async () => {
    prisma.order.findUnique.mockResolvedValue({ id: ORDER_ID, status: 'PAID' })

    const response = await sendCompletedEvent()

    expect(response.status).toBe(200)
    expect(stripe.checkout.sessions.retrieve).not.toHaveBeenCalled()
    expect(stripe.refunds.create).not.toHaveBeenCalled()
  })
})

test('creates the user from the Stripe email when the user is missing', async () => {
    prisma.user.findUnique.mockResolvedValue(null)
    prisma.user.create.mockResolvedValue({ id: 'u2', email: 'buyer@test.local' })
    prisma.product.updateMany.mockResolvedValue({ count: 1 })
    prisma.order.create.mockResolvedValue({ id: ORDER_ID, status: 'PAID', email: 'buyer@test.local' })

    const response = await sendCompletedEvent()

    expect(response.status).toBe(200)
    expect(prisma.user.create).toHaveBeenCalledWith({ data: { auth0Id: 'auth0|user1', email: 'buyer@test.local' } })
    expect(prisma.order.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: 'u2', status: 'PAID' }) }),
    )
  })

  describe('POST /webhook with a reserved (PENDING) order', () => {
  const pendingOrder = {
    id: ORDER_ID,
    status: 'PENDING',
    orderItems: [
      { productId: 'p1', quantity: 2 },
      { productId: 'p2', quantity: 1 },
    ],
  }

  test('marks the reserved order as paid without decreasing stock again', async () => {
    prisma.order.findUnique
      .mockResolvedValueOnce(pendingOrder)
      .mockResolvedValueOnce({ id: ORDER_ID, status: 'PAID', email: 'buyer@test.local', user: { email: 'a@test.local' } })
    prisma.order.updateMany.mockResolvedValue({ count: 1 })

    const response = await sendCompletedEvent()

    expect(response.status).toBe(200)
    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ORDER_ID, status: 'PENDING' },
        data: expect.objectContaining({ status: 'PAID', totalCents: 2000, email: 'buyer@test.local' }),
      }),
    )
    expect(prisma.product.updateMany).not.toHaveBeenCalled()
    expect(prisma.order.create).not.toHaveBeenCalled()
    expect(emailService.sendOrderConfirmationEmail).toHaveBeenCalledTimes(1)
  })

  test('does not send a second email when the event is delivered twice', async () => {
    prisma.order.findUnique.mockResolvedValue(pendingOrder)
    prisma.order.updateMany.mockResolvedValue({ count: 0 })

    const response = await sendCompletedEvent()

    expect(response.status).toBe(200)
    expect(emailService.sendOrderConfirmationEmail).not.toHaveBeenCalled()
  })

  test.each(['checkout.session.expired', 'checkout.session.async_payment_failed'])(
    '%s cancels the reserved order and restores stock',
    async (type) => {
      prisma.order.findUnique.mockResolvedValue(pendingOrder)
      prisma.order.updateMany.mockResolvedValue({ count: 1 })

      const response = await sendEvent(type)

      expect(response.status).toBe(200)
      expect(prisma.order.updateMany).toHaveBeenCalledWith({
        where: { id: ORDER_ID, status: 'PENDING' },
        data: { status: 'CANCELLED', cancelledAt: expect.any(Date) },
      })
      expect(prisma.product.updateMany).toHaveBeenCalledTimes(2)
      expect(prisma.product.updateMany).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { stock: { increment: 2 } },
      })
      expect(emailService.sendOrderCancelledEmail).not.toHaveBeenCalled()
    },
  )

  test('does not restore stock twice when the expired event is delivered again', async () => {
    prisma.order.findUnique.mockResolvedValue(pendingOrder)
    prisma.order.updateMany.mockResolvedValue({ count: 0 })

    const response = await sendEvent('checkout.session.expired')

    expect(response.status).toBe(200)
    expect(prisma.product.updateMany).not.toHaveBeenCalled()
  })

  test('ignores an expired session without a reserved order', async () => {
    prisma.order.findUnique.mockResolvedValue(null)

    const response = await sendEvent('checkout.session.expired')

    expect(response.status).toBe(200)
    expect(prisma.order.updateMany).not.toHaveBeenCalled()
  })
})