Ecommerce Store

A full-stack ecommerce application with a Next.js storefront and admin panel, and an Express API that handles checkout, Stripe webhooks, orders and emails.

-Live storefront: https://ecom-200825.vercel.app

-Live API: https://ecom-200825-api.onrender.com

Tech Stack

| Area     | Technology                                                                 |
| -------- | -------------------------------------------------------------------------- |
| Frontend | Next.js 16 (App Router), React, TypeScript, Tailwind CSS, shadcn/ui        |
| Backend  | Express, TypeScript, Zod, Pino, Jest                                       |
| Database | MongoDB Atlas with Prisma                                                  |
| Auth     | Auth0 (@auth0/nextjs-auth0 in the frontend, JWT validation in the backend) |
| Payments | Stripe Checkout and webhooks                                               |
| Emails   | Resend                                                                     |
| Images   | Vercel Blob                                                                |
| Hosting  | Vercel (frontend), Render (backend)                                        |


Project Structure

.
├── src/                # Next.js app (storefront, cart, profile, admin panel)
├── prisma/             # Prisma schema used by the frontend
├── ecom-backend/       # Express API
│   ├── src/
│   │   ├── controllers/
│   │   ├── middlewares/
│   │   ├── resources/  # routes, controllers and services per domain
│   │   └── server.ts
│   ├── prisma/         # Prisma schema used by the backend
│   └── tests/          # Jest tests
└── README.md

## Database Schema

Both apps use the same MongoDB database, and each has its own Prisma schema:

- `ecom-backend/prisma/schema.prisma`: the source of truth
- `prisma/schema.prisma`: a copy used by the frontend

When you change the schema, change the backend schema first, copy the models to the frontend schema (everything except the `generator` block), then run `npm run db:push` in `ecom-backend`.


How It Works

1. Customers browse products and add them to the cart. The cart is stored in localStorage. A guest cart is merged into the user's cart after login.

2. At checkout the frontend calls POST /v1/checkout on the backend. The backend validates stock, reserves it, creates a PENDING order and returns a Stripe Checkout URL.

3. Stripe sends webhook events to the backend:

- checkout.session.completed / checkout.session.async_payment_succeeded: the order becomes PAID and a confirmation email is sent.

- checkout.session.expired / checkout.session.async_payment_failed: the order becomes CANCELLED and the reserved stock is released.

- charge.refunded: the refund is recorded on the order.

4. Admins manage products (synced to Stripe) and orders (status, shipping, refunds) in the admin panel.

Prerequisites

- Node.js 20 or newer

- A MongoDB Atlas cluster (transactions require a replica set, which Atlas provides)

- Accounts for Auth0, Stripe (test mode), Resend and Vercel Blob

- Stripe CLI for local webhooks

Environment Variables

Both apps read their variables from a .env file. Copy the examples and fill in your own values:

cp .env.example .env
cp ecom-backend/.env.example ecom-backend/.env

Frontend (.env)

| Variable              | Description                                                                          |
| --------------------- | ------------------------------------------------------------------------------------ |
| AUTH0_DOMAIN          | Auth0 tenant domain, e.g. your-tenant.eu.auth0.com                                   |
| AUTH0_CLIENT_ID       | Client ID of the Auth0 Regular Web Application                                       |
| AUTH0_CLIENT_SECRET   | Client secret of the Auth0 application                                               |
| AUTH0_SECRET          | Random secret for encrypting the session cookie (openssl rand -hex 32)               |
| APP_BASE_URL          | Frontend URL, http://localhost:3000 locally                                          |
| AUTH0_AUDIENCE        | Identifier of the Auth0 API (must match the backend)                                 |
| AUTH0_NAMESPACE       | Namespace of the custom roles claim, with a trailing / (must match the Auth0 Action) |
| BACKEND_URL           | Backend URL, http://localhost:8000 locally                                           |
| DATABASE_URL          | MongoDB connection string                                                            |
| BLOB_READ_WRITE_TOKEN | Vercel Blob token for product images                                                 |
| STRIPE_SECRET_KEY     | Stripe secret key (sk_test_...), used to sync products to Stripe                     |

Backend (ecom-backend/.env)

| Variable              | Description                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| NODE_ENV              | development, test or production                                                                         |
| PORT                  | API port, default 8000                                                                                  |
| APP_ID                | Name used in logs, default api                                                                          |
| LOG_LEVEL             | Pino log level, e.g. debug or info                                                                      |
| REQUEST_LIMIT         | Maximum request body size, default 100kb                                                                |
| FRONTEND_URL          | Frontend URL, used for CORS and Stripe redirect URLs                                                    |
| DATABASE_URL          | MongoDB connection string (same database as the frontend)                                               |
| STRIPE_SECRET_KEY     | Stripe secret key (sk_test_...)                                                                         |
| STRIPE_WEBHOOK_SECRET | Webhook signing secret (whsec_...): from stripe listen locally, from the Stripe Dashboard in production |
| AUTH0_AUDIENCE        | Identifier of the Auth0 API                                                                             |
| AUTH0_ISSUER_BASE_URL | https://<your-tenant>.auth0.com/ with a trailing /                                                      |
| AUTH0_NAMESPACE       | Same namespace as in the frontend                                                                       |
| RESEND_API_KEY        | Resend API key (re_...). Optional: without it, emails are only logged                                   |
| MAIL_FROM             | Sender address. Use onboarding@resend.dev until your domain is verified                                 |


Auth0 Setup

1. Create a Regular Web Application.

- Allowed Callback URLs: http://localhost:3000/auth/callback

- Allowed Logout URLs: http://localhost:3000

- Add the production URLs as well when deploying.

2. Create an API. Its Identifier is the value of AUTH0_AUDIENCE.

3. Create a role named admin under User Management > Roles.

4. Add a Post Login Action that copies the user's roles into the ID and access tokens, then add it to the Login flow:

exports.onExecutePostLogin = async (event, api) => {
  const namespace = "https://your-namespace.com/"; // same as AUTH0_NAMESPACE
  const roles = event.authorization?.roles ?? [];
  api.idToken.setCustomClaim(`${namespace}roles`, roles);
  api.accessToken.setCustomClaim(`${namespace}roles`, roles);
};


Making a User Admin

1. Sign up in the app with the user you want to make admin.

2. In the Auth0 Dashboard, open User Management > Users, select the user and assign the admin role on the Roles tab.

3. Log out and log in again so the new role is included in the tokens.

The role is read from Auth0. The role field in the database is synced on each authenticated API request and is only used for display.


Local Development

1. Install dependencies:

npm install
cd ecom-backend && npm install

2. Push the Prisma schema to MongoDB and generate the clients:

cd ecom-backend
npm run db:push
cd ..
npx prisma generate

3. Start the backend (terminal 1):

cd ecom-backend
npm run dev

4. Forward Stripe webhooks to the backend (terminal 2):

stripe login
cd ecom-backend
npm run stripe:listen

Copy the whsec_... value printed by this command into STRIPE_WEBHOOK_SECRET in ecom-backend/.env and restart the backend. Keep this terminal running while testing payments, otherwise orders stay PENDING.

5. Start the frontend (terminal 3):

npm run dev

6. Open http://localhost:3000.

Adding Products

There is no seed script. Log in as an admin and create products at /admin/products/new. Each product is created in Stripe as well, and its images are uploaded to Vercel Blob.

Test Payments

Use the Stripe test card 4242 4242 4242 4242 with any future expiry date and any CVC.

Scripts

Frontend (root folder):

| Command       | Description                                         |
| ------------- | --------------------------------------------------- |
| npm run dev   | Start the development server                        |
| npm run build | Generate the Prisma client and build for production |
| npm run start | Start the production build                          |
| npm run lint  | Run ESLint                                          |

Backend (ecom-backend):

| Command                         | Description                                       |
| ------------------------------- | ------------------------------------------------- |
| npm run dev                     | Start the API with nodemon and pretty logs        |
| npm run build                   | Generate the Prisma client and compile TypeScript |
| npm run start                   | Start the compiled API                            |
| npm test                        | Run the Jest tests                                |
| npm run test-coverage           | Run the tests with a coverage report              |
| npm run lint / npm run lint:fix | Run ESLint (and fix issues)                       |
| npm run typecheck               | Check types without building                      |
| npm run db:push                 | Push the Prisma schema to MongoDB                 |
| npm run db:generate             | Generate the Prisma client                        |
| npm run stripe:listen           | Forward Stripe webhooks to localhost:8000/webhook |

Deployment

Frontend on Vercel:

- Add all frontend environment variables in the Vercel project settings.

- Set APP_BASE_URL to the Vercel URL and BACKEND_URL to the Render URL.

- Add the Vercel URL to the Allowed Callback URLs and Allowed Logout URLs in Auth0.

Backend on Render:

- Root directory: ecom-backend

- Build command: npm install && npm run build

- Start command: npm run start

- Add all backend environment variables. Set FRONTEND_URL to the Vercel URL and NODE_ENV to production.


Stripe Webhook in Production

1. In the Stripe Dashboard, open Developers > Webhooks and add an endpoint: https://<your-render-url>/webhook.

2. Select these events:

- checkout.session.completed

- checkout.session.async_payment_succeeded

- checkout.session.expired

- checkout.session.async_payment_failed

- charge.refunded

3. Copy the endpoint's signing secret into STRIPE_WEBHOOK_SECRET on Render.

