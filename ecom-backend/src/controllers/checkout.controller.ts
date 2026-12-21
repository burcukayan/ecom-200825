import { Request, Response, NextFunction } from 'express'
import { z } from 'zod'
import { isObjectId } from '../common/validation'
import checkoutService, { CheckoutError, MAX_QUANTITY_PER_PRODUCT } from '../services/checkout/service'

const checkoutSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().refine(isObjectId, 'Invalid product id'),
        quantity: z.number().int().min(1).max(MAX_QUANTITY_PER_PRODUCT),
      }),
    )
    .min(1, 'Cart is empty')
    .max(50),
})

export const createCheckout = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!req.user) return res.status(404).json({ error: 'User not found.' })

    const parsed = checkoutSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid cart' })
    }

    const { url } = await checkoutService.createCheckoutSession(req.user, parsed.data.items)
    res.status(201).json({ url })
  } catch (error) {
    if (error instanceof CheckoutError) return res.status(error.status).json({ error: error.message })
    next(error)
  }
}
