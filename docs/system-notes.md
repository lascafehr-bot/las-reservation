# LAS reservation system: maintenance notes

- **Public site:** https://reservation.lascafe.sa (Cloudflare Pages project `las-booking`, deploys on push to `main`).
- **Staff board:** `/staff/`. API in `functions/api/[[path]].js`, shared code in `functions/_lib/`.
- **Database:** Cloudflare D1 `las-reservation-db` (binding `DB`). Schema: `migrations/0001_init.sql`.
  Apply new migrations: `npm run db:remote`.
- **Secrets** (Cloudflare Pages project settings, never in git):
  - `STAFF_PIN`: the staff login number. Change with
    `npx wrangler pages secret put STAFF_PIN --project-name las-booking`, then redeploy or wait for the next deploy.
  - `SESSION_SECRET`: signs login cookies. Changing it logs every device out.
- **Local development:** copy `.dev.vars` with test values for both secrets, then `npm run db:local`, `npm run dev`
  (http://localhost:8788) and `npm run test:api` against a fresh local database.
- **Time zone:** reports use Asia/Riyadh (UTC+3).
- **Data:** finished or cancelled bookings are deleted after the retention period set in the staff settings.
- **Not built:** automatic SMS/WhatsApp sending (staff sends a prepared WhatsApp message with one tap), Cloudflare Turnstile on the booking form.
