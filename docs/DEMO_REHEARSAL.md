# Demo rehearsal checklist

## Before the session

- [ ] Start the backend with the demo account: `DEMO_DRIVER=true npm run dev` in `backend/`
      (or set `DEMO_DRIVER=true` in `backend/.env`). The log must show
      `demo driver DEMO001 created and approved` or `demo driver DEMO001 already exists`.
- [ ] Start the frontend with `npm run dev` in `frontend/` on **http://localhost:5173**. The backend
      only accepts that origin (`CLIENT_ORIGIN`). Vite moves to another port if 5173 is taken, so close
      any other dev server first.
- [ ] Sign in once with `DEMO001` / `1234`, then sign out. This also clears any earlier wrong-PIN count.

`DEMO_DRIVER` is ignored when `NODE_ENV=production`, which includes the backend Docker image. For the
demo, run the backend with `npm run dev`.

## Demo 03: invalid login

- [ ] **Never enter more than 2 wrong PINs in a row on stage.** Five wrong PINs in a row lock the
      account for 5 minutes (`LOGIN_MAX_ATTEMPTS=5`, `LOGIN_LOCK_S=300`). A successful login resets the
      count. Restarting the backend does **not** unlock the account.
- [ ] A wrong employee ID does not count towards any lock, so use a wrong ID for the first failure.
- [ ] If the account does lock, wait out the lock, or restart the backend with a lower
      `LOGIN_LOCK_S`, which only affects new locks.

### Script

1. Type employee ID `WRONG42`, PIN `1234`, tap **Sign in**. Audience sees: "Employee ID or PIN is incorrect." under the PIN field. Still on the login screen.
2. Point out that the ID is still filled in, the PIN is empty and the cursor is in the PIN field. The message does not say whether the ID exists.
3. Replace the ID with `DEMO001`, type PIN `9999`, tap **Sign in**. Audience sees the **same** message, so a real ID with a wrong PIN looks identical to an unknown ID.
4. The ID `DEMO001` stays filled in and the cursor is back in the empty PIN field, ready for another attempt.
5. Type PIN `1234`, tap **Sign in**. Audience sees the login succeed and the dashboard open for Demo Driver (Victoria Hospital).
6. Recap: 2 failures, both with the same message, no hint about which part was wrong, and a normal sign-in right after.
