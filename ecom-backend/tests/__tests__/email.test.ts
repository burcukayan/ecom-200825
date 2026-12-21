import { prisma, resetPrismaMock } from '../helpers/prisma-mock'
import { sendMail } from '../../src/common/mailer'
import emailService from '../../src/services/email/service'

jest.mock('../../src/common/prisma', () => jest.requireActual('../helpers/prisma-mock'))
jest.mock('../../src/common/mailer', () => ({ sendMail: jest.fn() }))

const mockSendMail = jest.mocked(sendMail)
const ORDER_ID = '66f0c0ffee0000000000abcd'

const order = {
  id: ORDER_ID,
  totalCents: 2000,
  currency: 'EUR' as const,
  shippingAddress: null,
  email: 'buyer@test.local',
  user: { email: 'account@test.local' },
  orderItems: [{ name: 'Mug', quantity: 2, priceCents: 1000, currency: 'EUR' as const }],
}

beforeEach(() => {
  jest.resetAllMocks()
  resetPrismaMock()
})

describe('sendOrderConfirmationEmail', () => {
  test('saves the sent date when the email is sent', async () => {
    mockSendMail.mockResolvedValue({ sent: true })

    await emailService.sendOrderConfirmationEmail(order, 'buyer@test.local')

    expect(mockSendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'buyer@test.local', idempotencyKey: `order-confirmation/${ORDER_ID}` }),
    )
    expect(prisma.order.update).toHaveBeenCalledWith({
      where: { id: ORDER_ID },
      data: { confirmationEmailSentAt: expect.any(Date), confirmationEmailError: null },
    })
  })

  test('saves the error and leaves the sent date empty when the email fails', async () => {
    mockSendMail.mockResolvedValue({ sent: false, error: 'Rate limit exceeded' })

    await emailService.sendOrderConfirmationEmail(order, 'buyer@test.local')

    expect(prisma.order.update).toHaveBeenCalledWith({
      where: { id: ORDER_ID },
      data: { confirmationEmailError: 'Rate limit exceeded' },
    })
  })

  test('does not throw when saving the result fails', async () => {
    mockSendMail.mockResolvedValue({ sent: true })
    prisma.order.update.mockRejectedValue(new Error('DB down'))

    await expect(emailService.sendOrderConfirmationEmail(order, 'buyer@test.local')).resolves.toBeUndefined()
  })
})

describe('retryFailedConfirmationEmails', () => {
  test('retries recent paid orders without a sent date', async () => {
    prisma.order.findMany.mockResolvedValue([order])
    mockSendMail.mockResolvedValue({ sent: true })

    const count = await emailService.retryFailedConfirmationEmails()

    expect(count).toBe(1)
    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: 'PAID', confirmationEmailSentAt: null }),
      }),
    )
    expect(mockSendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'buyer@test.local' }))
  })

  test('does nothing when there are no failed emails', async () => {
    prisma.order.findMany.mockResolvedValue([])

    const count = await emailService.retryFailedConfirmationEmails()

    expect(count).toBe(0)
    expect(mockSendMail).not.toHaveBeenCalled()
  })
})
