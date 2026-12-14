# SchoolDesk

A college management starter built with Node.js, SQLite, and a responsive browser interface. It includes a role-based administrator, teacher, and student portal.

## Run locally

Requires Node.js 22.5 or newer.

```powershell
npm install
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). The SQLite database is created automatically at `data/school.sqlite`.

Set `PORT` to choose another port. By default, the development server binds only to `127.0.0.1`.

## Included modules

- Programs, departments, courses, sections, and student enrollments
- Student and faculty profiles
- Teacher access limited to assigned sections, their rosters, and attendance
- Student access limited to their own profile, courses, attendance, and fees
- Tuition invoices, payment records, partial payments, and balances
- Student and teacher self-signup requests, with administrator approval against existing profiles
- College event calendar managed by administrators
- Equipment requests, staff approval, QR-assisted checkout/return, overdue flags, and borrowing suspensions
- A local FAQ assistant for portal and equipment questions

## College data model

`schema.sql` defines departments, programs, faculty, courses, course sections, enrollments, attendance, tuition invoices/payments, user accounts, signup requests, events, equipment, and equipment loans. On an existing database, startup adds new tables/columns without deleting existing student or teacher records.

Public signup is available in production. Requests stay pending until an administrator matches the applicant to an existing student or teacher profile and approves the account; signup does not create school profiles. Students can request equipment, while teachers and administrators can review and approve requests and manage pickup/return. Borrowing is limited to two items at a time for 24 hours, and staff must verify a school ID at pickup. A late return is flagged and suspends the borrower from further requests for three days. Students can see their own loans; borrower details and QR/tag lookup are restricted to staff. Camera scanning requires a browser with `BarcodeDetector` support and camera permission; staff can enter the printed tag manually as a fallback. The assistant is a local FAQ helper and does not access private student records.

## Deploy backend on Render and frontend on Vercel

The Node.js API and SQLite database run on Render. Vercel serves the static files from `public/`; `public/vercel.json` forwards frontend `/api/*` requests to `https://schooldesk.onrender.com`. This keeps browser requests same-origin for session cookies and CSRF protection. If Render assigns a different service URL, update the rewrite destination before deploying the frontend.

### Render backend

1. In Render, create a **Blueprint** from this GitHub repository. Render reads the root `render.yaml` to configure the web service and its persistent disk.
2. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` when prompted. Use a unique password with at least 16 characters. Enter both as Render secrets; never commit them or send them in chat.
3. Deploy the service and confirm `https://schooldesk.onrender.com/api/health` responds successfully.

The Blueprint uses one paid `0.5c-512mb` web-service instance and a 1 GB persistent disk, which may incur charges. The persistent disk stores SQLite at `/var/data/school.sqlite`; Render's normal filesystem is temporary.

### Vercel frontend

1. Import the same GitHub repository into Vercel.
2. Set **Root Directory** to `public` and use the **Other** framework preset. No build command or environment variables are required.
3. Deploy. The Vercel domain serves the interface and proxies `/api/*` to Render. Check `https://<your-vercel-domain>/api/health` after deployment.

The administrator first creates student and faculty profiles. Applicants can then submit signup requests, which the administrator reviews and matches to those profiles in Accounts. Teachers can manage attendance only for assigned sections; students see only their own portal data.

Admin, teacher, and student accounts have separate permissions. The configured administrator credentials are kept in Render environment secrets; teacher and student password hashes are stored in SQLite. Keep access restricted, use Render's disk snapshots as one recovery option, and maintain a separate tested backup before storing real student information. This starter does not include audit logs or self-service password resets.

## Important

Local development runs as an administrator without authentication and binds only to `127.0.0.1`; public signup is disabled in this mode. Production mode requires `ADMIN_EMAIL` and `ADMIN_PASSWORD`, enables role-based logins and public signup, uses secure session cookies and CSRF checks, and binds to Render's network interface. Do not expose a development-mode server publicly. Keep the local SQLite database under `data/`; do not commit it. The schema is in the root `schema.sql` and is applied by the backend at startup.
