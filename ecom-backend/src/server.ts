import './common/env'
import * as os from 'os'
import app from './app'
import logger from './common/logger'
import { env } from './common/env'
import { prisma } from './common/prisma'
import emailService from './services/email/service'

const server = app.listen(env.PORT, () => {
  logger.info(`up and running in ${env.NODE_ENV} @: ${os.hostname()} on port ${env.PORT}`)
})

const EMAIL_RETRY_INTERVAL_MS = 10 * 60 * 1000
const retryEmails = () =>
  emailService.retryFailedConfirmationEmails().catch((err) => logger.error({ err }, 'Email retry job failed'))
const emailRetryTimer = setInterval(retryEmails, EMAIL_RETRY_INTERVAL_MS)
emailRetryTimer.unref()
void retryEmails()

const shutdown = async (signal: string) => {
  logger.info(`${signal} received, shutting down`)
  clearInterval(emailRetryTimer)
  server.close(async () => {
    await prisma.$disconnect()
    process.exit(0)
  })
}
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))
