import supertest from 'supertest'
import app from '../../src/app'
import { prisma, resetPrismaMock } from '../helpers/prisma-mock'
import { stripe } from '../helpers/stripe-mock'

jest.mock('../../src/common/prisma', () => jest.requireActual('../helpers/prisma-mock'))
jest.mock('../../src/common/stripe', () => jest.requireActual('../helpers/stripe-mock'))
jest.mock('../../src/middlewares/auth', () => jest.requireActual('../helpers/auth-mock'))

const request = supertest(app)
const PRODUCT_ID = '66f0c0ffee0000000000aaaa'

const customer = {
  id: 'u1',
  auth0Id: 'auth0|customer',
  email: 'customer@test.local',
  emailVerified: false,
  role: 'CUSTOMER',
}
const mug = {
  id: PRODUCT_ID,
  name: 'Mug',
  priceCents: 1000,
  currency: 'EUR',
  stock: 5,
  stripePriceId: 'price_1',
}

const checkout = (items: unknown) =>
  request.post('/v1/checkout').set('Authorization', 'Bearer customer').send({ items })

beforeEach(() => {
  jest.resetAllMocks()
  resetPrismaMock()
  prisma.user.findUnique.mockResolvedValue(customer)
  prisma.order.findMany.mockResolvedValue([])
  prisma.product.findMany.mockResolvedValue([mug])
  prisma.product.updateMany.mockResolvedValue({ count: 1 })
  stripe.checkout.sessions.create.mockResolvedValue({ id: 'cs_new', url: 'https://checkout.stripe.test/cs_new' })
  stripe.checkout.sessions.expire.mockResolvedValue({})
})

describe('POST /v1/checkout', () => {
  test('returns 401 without a token', async () => {
    const response = await request.post('/v1/checkout').send({ items: [] })
    expect(response.status).toBe(401)
  })

  test('returns 400 for an empty cart', async () => {
    const response = await checkout([])
    expect(response.status).toBe(400)
    expect(response.body).toEqual({ error: 'Cart is empty' })
  })

  test('merges duplicate lines and rejects more than 20 of one product', async () => {
    const response = await checkout([
      { productId: PRODUCT_ID, quantity: 15 },
      { productId: PRODUCT_ID, quantity: 10 },
    ])
    expect(response.status).toBe(400)
    expect(response.body).toEqual({ error: 'You can buy at most 20 of each product.' })
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled()
  })

  test('creates a session, reserves stock and saves a pending order', async () => {
    const response = await checkout([
      { productId: PRODUCT_ID, quantity: 1 },
      { productId: PRODUCT_ID, quantity: 2 },
    ])

    expect(response.status).toBe(201)
    expect(response.body).toEqual({ url: 'https://checkout.stripe.test/cs_new' })
    expect(stripe.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        line_items: [{ price: 'price_1', quantity: 3 }],
        client_reference_id: 'auth0|customer',
        expires_at: expect.any(Number),
      }),
    )
    expect(prisma.product.updateMany).toHaveBeenCalledWith({
      where: { id: PRODUCT_ID, stock: { gte: 3 } },
      data: { stock: { decrement: 3 } },
    })
    expect(prisma.order.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'u1',
        stripeSessionId: 'cs_new',
        status: 'PENDING',
        totalCents: 3000,
        orderItems: { create: [expect.objectContaining({ productId: PRODUCT_ID, quantity: 3, priceCents: 1000 })] },
      }),
    })
  })

  test('returns 409 without opening a session when stock is too low', async () => {
    const response = await checkout([{ productId: PRODUCT_ID, quantity: 6 }])

    expect(response.status).toBe(409)
    expect(response.body).toEqual({ error: 'Only 5 left in stock for "Mug".' })
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled()
  })

  test('expires the new session when someone else took the stock at the same time', async () => {
    prisma.product.updateMany.mockResolvedValue({ count: 0 })

    const response = await checkout([{ productId: PRODUCT_ID, quantity: 1 }])

    expect(response.status).toBe(409)
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith('cs_new')
    expect(prisma.order.create).not.toHaveBeenCalled()
  })

  test('closes the previous open session and releases its stock first', async () => {
    prisma.order.findMany.mockResolvedValue([{ stripeSessionId: 'cs_old' }])
    stripe.checkout.sessions.retrieve.mockResolvedValue({ id: 'cs_old', status: 'open' })
    prisma.order.findUnique.mockResolvedValue({
      id: 'o_old',
      status: 'PENDING',
      orderItems: [{ productId: PRODUCT_ID, quantity: 2 }],
    })
    prisma.order.updateMany.mockResolvedValue({ count: 1 })

    const response = await checkout([{ productId: PRODUCT_ID, quantity: 1 }])

    expect(response.status).toBe(201)
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith('cs_old')
    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o_old', status: 'PENDING' },
      data: { status: 'CANCELLED', cancelledAt: expect.any(Date) },
    })
    expect(prisma.product.updateMany).toHaveBeenCalledWith({
      where: { id: PRODUCT_ID },
      data: { stock: { increment: 2 } },
    })
  })

  test('does not touch a previous session that is already completed', async () => {
    prisma.order.findMany.mockResolvedValue([{ stripeSessionId: 'cs_old' }])
    stripe.checkout.sessions.retrieve.mockResolvedValue({ id: 'cs_old', status: 'complete' })

    const response = await checkout([{ productId: PRODUCT_ID, quantity: 1 }])

    expect(response.status).toBe(201)
    expect(stripe.checkout.sessions.expire).not.toHaveBeenCalledWith('cs_old')
    expect(prisma.order.updateMany).not.toHaveBeenCalled()
  })
})
