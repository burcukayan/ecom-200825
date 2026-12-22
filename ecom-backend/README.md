# Ecommerce API

Express API of the Ecommerce Store. It handles checkout, Stripe webhooks, orders, admin endpoints and emails.

Setup, environment variables, scripts and deployment are documented in the [main README](../README.md).

## Quick Start

```bash
cp .env.example .env   # fill in your values
npm install
npm run db:push
npm run dev            # http://localhost:8000
npm run stripe:listen  # in a second terminal
```