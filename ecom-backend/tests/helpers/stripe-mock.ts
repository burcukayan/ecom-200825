import Stripe from 'stripe'

const realStripe = new Stripe('sk_test_dummy')

export const endpointSecret = 'whsec_test_dummy'

export const stripe = {
  webhooks: realStripe.webhooks,
  checkout: {
    sessions: { create: jest.fn(), retrieve: jest.fn(), list: jest.fn(), expire: jest.fn() },
  },
  refunds: { create: jest.fn(), list: jest.fn() },
}
