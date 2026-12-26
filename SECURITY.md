# Security policy

Please report vulnerabilities privately to the repository owner instead
of opening a public issue. Include reproduction steps and the affected
version (`APP_VERSION` in the admin footer / `/api/health`).

Security invariants of this project:

- Admin is never publicly accessible; authentication is required from
  first setup.
- Payment and email credentials are encrypted at rest with
  `MASTER_ENCRYPTION_KEY` and only ever shown masked.
- Download links are signed and expiring.
- Webhooks are signature-verified and idempotent.
