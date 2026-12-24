Ecommerce Store

A full-stack ecommerce application. This repository contains the Next.js storefront and admin panel. The Express API that handles checkout, Stripe webhooks, orders and emails lives in its own repository: ecom-200825-backend.
- Live storefront: https://ecom-200825.vercel.app
- Live API: https://ecom-200825-api.onrender.com

Tech Stack

| Area     | Technology                                                                 
|----------|----------------------------------------------------------------------------
| Frontend | Next.js 16 (App Router), React, TypeScript, Tailwind CSS, shadcn/ui        
| Backend  | Express, TypeScript, Zod, Pino, Jest (separate repository)                 
| Database | MongoDB Atlas with Prisma                                                  
| Auth     | Auth0 (@auth0/nextjs-auth0 in the frontend, JWT validation in the backend) 
| Payments | Stripe Checkout and webhooks                                               
| Emails   | Resend                                                                     
| Images   | Vercel Blob                                                                
| Testing  | Jest, React Testing Library, Playwright                                    
| Hosting  | Vercel (frontend), Render (backend)                                        

Project Structure

```text
.
├── src/            # Next.js app (storefront, cart, profile, admin panel)
├── prisma/         # Prisma schema used by the frontend
├── e2e/            # Playwright end-to-end tests
├── public/
└── README.md
```

How It Works

Customers browse products and add them to the cart. The cart is stored in localStorage. A guest cart is merged into the user's cart after login.
At checkout the frontend calls POST /v1/checkout on the backend. The backend validates stock, reserves it, creates a PENDING order and returns a Stripe Checkout URL.
Stripe sends webhook events to the backend, which marks the order as PAID or CANCELLED, records refunds and sends emails.
Admins manage products (synced to Stripe) and orders (status, shipping, refunds) in the admin panel.

Database Schema

The frontend and the backend use the same MongoDB database, and each has its own Prisma schema:
- prisma/schema.prisma in the backend repository: the source of truth
- prisma/schema.prisma in this repository: a copy used by the frontend
When you change the schema, change the backend schema first, copy the models to the frontend schema (everything except the generator block), then run npm run db:push in the backend.

Prerequisites

- Node.js 20 or newer
- A MongoDB Atlas cluster (transactions require a replica set, which Atlas provides)
- Accounts for Auth0, Stripe (test mode), Resend and Vercel Blob
- Stripe CLI for local webhooks
- The backend repository cloned next to this one:

```text

e commerce/
├── ecom-200825/          # this repository
└── ecom-200825-backend/  # the API
```

Environment Variables

Copy the example and fill in your own values:

```cp .env.example .env```

| Variable              | Description                                                                          
|-----------------------|--------------------------------------------------------------------------------------
| AUTH0_DOMAIN          | Auth0 tenant domain, e.g. your-tenant.eu.auth0.com                                   
| AUTH0_CLIENT_ID       | Client ID of the Auth0 Regular Web Application                                       
| AUTH0_CLIENT_SECRET   | Client secret of the Auth0 application                                               
| AUTH0_SECRET          | Random secret for encrypting the session cookie (openssl rand -hex 32)               
| APP_BASE_URL          | Frontend URL, http://localhost:3000 locally                                          
| AUTH0_AUDIENCE        | Identifier of the Auth0 API (must match the backend)                                 
| AUTH0_NAMESPACE       | Namespace of the custom roles claim, with a trailing / (must match the Auth0 Action) 
| BACKEND_URL           | Backend URL, http://localhost:8000 locally                                           
| DATABASE_URL          | MongoDB connection string                                                            
| BLOB_READ_WRITE_TOKEN | Vercel Blob token for product images                                                 
| STRIPE_SECRET_KEY     | Stripe secret key (sk_test_...), used to sync products to Stripe                     


The backend variables are documented in the backend README.

Auth0 Setup

1) Create a Regular Web Application.
     - Allowed Callback URLs: http://localhost:3000/auth/callback
     - Allowed Logout URLs: http://localhost:3000
     - Add the production URLs as well when deploying.
2) Create an API. Its Identifier is the value of AUTH0_AUDIENCE.
3) Create a role named admin under User Management > Roles.
4) Add a Post Login Action that copies the user's roles into the ID and access tokens, then add it to the Login flow:

```js
exports.onExecutePostLogin = async (event, api) => {
  const namespace = "https://your-namespace.com/"; // same as AUTH0_NAMESPACE
  const roles = event.authorization?.roles ?? [];
  api.idToken.setCustomClaim(`${namespace}roles`, roles);
  api.accessToken.setCustomClaim(`${namespace}roles`, roles);
};
```

Making a User Admin

1) Sign up in the app with the user you want to make admin.
2) In the Auth0 Dashboard, open User Management > Users, select the user and assign the admin role on the Roles tab.
3) Log out and log in again so the new role is included in the tokens.
The role is read from Auth0. The role field in the database is synced on each authenticated API request and is only used for display.

Local Development

1) Set up and start the backend by following the backend README. Keep npm run dev and npm run stripe:listen running there.
2) Install the frontend dependencies and generate the Prisma client:

```bash
npm install
npx prisma generate
```

3) Start the frontend:

```bash
npm run dev
```
4) Open http://localhost:3000.

Adding Products

There is no seed script. Log in as an admin and create products at /admin/products/new. Each product is created in Stripe as well, and its images are uploaded to Vercel Blob.

Test Payments

Use the Stripe test card 4242 4242 4242 4242 with any future expiry date and any CVC.

Testing
Unit tests

```bash
npm test
```

End-to-end tests
The Playwright tests log in with two Auth0 test accounts: one with the admin role and one without. Create a .env.e2e file in the root folder:

```text

E2E_ADMIN_EMAIL=...
E2E_ADMIN_PASSWORD=...
E2E_USER_EMAIL=...
E2E_USER_PASSWORD=...
```

Both accounts need at least one order. Place one test order with each account before the first run.

```bash
npm run test:e2e
```

Playwright starts the frontend and the backend if they are not already running. It looks for the backend in ../ecom-200825-backend; set BACKEND_DIR in .env.e2e if it is somewhere else. To run the tests against another URL, set E2E_BASE_URL.

Scripts

| Command             | Description                                         
|---------------------|-----------------------------------------------------
| npm run dev         | Start the development server                        
| npm run build       | Generate the Prisma client and build for production 
| npm run start       | Start the production build                          
| npm run lint        | Run ESLint                                          
| npm test            | Run the Jest unit tests                             
| npm run test:watch  | Run the Jest tests in watch mode                    
| npm run test:e2e    | Run the Playwright end-to-end tests                 
| npm run test:e2e:ui | Open the Playwright UI                              


Deployment

The frontend is deployed on Vercel from the main branch.
- Add all frontend environment variables in the Vercel project settings.
- Set APP_BASE_URL to the Vercel URL and BACKEND_URL to the Render URL.
- Add the Vercel URL to the Allowed Callback URLs and Allowed Logout URLs in Auth0.
The backend deployment is described in the backend README.
The backend runs on Render's free plan, which sleeps after a period of inactivity. The first request after that can take 30 to 60 seconds.
