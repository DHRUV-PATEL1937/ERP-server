# Harvest API

Standalone Express/Mongoose REST service. Never serves frontend assets. Use Node.js 22.14+ (current patched LTS in production) and MongoDB replica set/Atlas.

1. `npm ci`
2. Copy `.env.example` to `.env` and set MONGODB_URI, random 32+ character JWT_SECRET, and exact comma-separated CORS_ORIGINS (no trailing slashes).
3. `npm run dev` for watch, or `npm start` for deployment. Development binds 127.0.0.1; NODE_ENV=production binds 0.0.0.0. PORT defaults to 4000.

## Operator commands

- `npm run seed`: development-only connected sample organization, products, contacts, orders, purchase, invoice/payment, expense, supplier offers, buying window, draft harvest, effective pricing, recurring schedule, employee/pay rate and handbook article. Requires BOOTSTRAP_EMAIL and BOOTSTRAP_PASSWORD (12+). Refuses production or an existing bootstrap email. Stock starts zero.
- `npm run bootstrap`: creates an empty organization and administrator transactionally, including production. Set ORGANIZATION_NAME, BOOTSTRAP_EMAIL and BOOTSTRAP_PASSWORD; remove the credentials afterward. Duplicate email aborts.
- `npm run reset-password`: trusted operator workflow. Set RESET_EMAIL and a strong RESET_PASSWORD; hashes the password, revokes sessions, writes an activity event, and prints no credentials. Remove RESET_PASSWORD afterward. No public email delivery is configured.
- `node scripts/import-reference-catalogue.js`: optional catalogue fixture for the pre-seeded local demo replica set on port 27117. Uses sample prices for new items. It is separate from cloud database setup.

## Configuration

NODE_ENV; PORT; MONGODB_URI (replica set is mandatory for transactions); JWT_SECRET; CORS_ORIGINS. RECURRING_JOBS_ENABLED defaults false; true polls due schedules once a minute. Bootstrap/reset values are operator-only secrets, never frontend variables. HTTPS termination, MongoDB network rules, backups, proxy trust and distributed rate limiting belong to deployment configuration. Health path GET `/api/v1/health` reports 200 only with a connected database. SIGINT/SIGTERM stop jobs and close connections.

Auth uses bearer tokens and checks session revocation. Staff and customer ordering use separate sessions. Public forms record enquiries for staff review. Image upload is authenticated, raw JPEG/PNG/WebP, signature checked, capped at 1 MB, and stored in tenant-scoped MongoDB documents.

## Checks

`npm run lint`, `npm test`. Tests start isolated MongoDB replica sets and can download a binary on first use. Operator-script tests use only their temporary database. `scripts/test-server.js` is a loopback-only ephemeral browser fixture.
