# Security

## Reporting vulnerabilities

Please open a [GitHub Security Advisory](https://github.com/thao921228/Intelligent_Training_Examination_System/security/advisories/new) or a private issue if you discover a security problem.

## Deployment checklist (production)

- Copy `.env.example` to `.env` and **never commit** `.env`.
- Set a strong random `JWT_SECRET` (not the default in `.env.example`).
- Change or remove the default admin account (`admin@company.com` / `admin123`) created on first empty database.
- Rotate `LLM_API_KEY`, database passwords, and OSS keys if they were ever exposed.
- Restrict admin APIs and use HTTPS in production.

## Sample data

The public repository ships with fictional users in `server/data/users_seed.csv` (`@example.com` only). Replace with your own data for real deployments.
