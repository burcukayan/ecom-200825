import supertest from 'supertest'
import app from '../../src/app'

const request = supertest(app)

describe('app', () => {
  test('GET / returns the health check message', async () => {
    const response = await request.get('/')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ 'health-check': 'OK: top level api working' })
  })

  test('returns 404 for an unknown endpoint', async () => {
    const response = await request.get('/v1/does-not-exist')

    expect(response.status).toBe(404)
    expect(response.body).toHaveProperty('error')
  })
})
