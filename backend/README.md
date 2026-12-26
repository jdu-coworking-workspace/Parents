### How to Run the Admin Panel Backend

#### Prerequisites

- Node.js (v14 or later)
- npm (v6 or later)
- MySQL (v8.2 or later)

#### Setting Up Environment

1. **Create a MySQL Database**:
Create a MySQL database and note down the host, database name, port, username, and password.

2. **Run the database migration**:
Migrate the `database.sql` file.

3. **Create `.env`**:
Ensure you have a `.env` file in the root directory of your project. This file should contain the necessary
environment variables for your application.

```shell
NODE_ENV="development"
PORT=3001

HOST="MySQL-8.2"
DATABASE="Parents"
DB_PORT="3306"
USER="root"
PASSWORD=""

PER_PAGE=10

SERVICE_REGION=""
ACCESS_KEY=""
SECRET_ACCESS_KEY=""

PARENT_POOL_ID=""
PARENT_CLIENT_ID=""
ADMIN_POOL_ID=""
ADMIN_CLIENT_ID=""

BUCKET_NAME=""
BUCKET_ACCESS_KEY=""
BUCKET_SECRET_ACCESS_KEY=""

SNS_ARN=""

USE_MOCK_COGNITO="false"

# Admin Google OAuth
COGNITO_DOMAIN="https://your-cognito-domain.auth.ap-northeast-1.amazoncognito.com"
BACKEND_URL="https://api.parents.jdu.uz"
FRONTEND_URL="https://www.parents.jdu.uz"
ALLOWED_FRONTEND_URLS="https://www.parents.jdu.uz,https://parents.jdu.uz"

```

4. **Environment "Variables**":

- `PORT`: The port number on which the server will run.
- `HOST`: The host of the MySQL database.
- `DATABASE`: The name of the MySQL database.
- `DB_PORT`: The port of the MySQL database.
- `USER`: The username of the MySQL database.
- `PASSWORD`: The password of the MySQL database.
- `PER_PAGE`: The number of items to display per page.
- `SERVICE_REGION`: The region of the AWS service.
- `ACCESS_KEY`: The access key of the AWS service.
- `SECRET_ACCESS_KEY`: The secret access key of the AWS service.
- `PARENT_POOL_ID`: The pool ID of the parent user.
- `PARENT_CLIENT_ID`: The client ID of the parent user.
- `ADMIN_POOL_ID`: The pool ID of the admin user.
- `ADMIN_CLIENT_ID`: The client ID of the admin user.
- `USE_MOCK_COGNITO`: Whatever hasn't aws services to use mock cognito.
- `COGNITO_DOMAIN`: Cognito hosted UI domain used for OAuth token/userinfo endpoints.
- `BACKEND_URL`: Public backend base URL used to build Google callback endpoint.
- `FRONTEND_URL`: Canonical frontend URL used as OAuth redirect state target.
- `ALLOWED_FRONTEND_URLS`: Comma-separated allowlist of valid frontend redirect bases.

#### API request limits

Express does not trust `X-Forwarded-For`. In the production Lambda path,
`serverless-http` takes the client IP from API Gateway's event `sourceIp` (under
`requestContext.identity` for REST APIs or `requestContext.http` for HTTP APIs) and
sets it as the socket remote address, which Express uses directly. Do not change
Express `trust proxy` to `true` or a hop count: that would let a client-supplied
forwarding header influence the rate-limit identity. If the deployment adds another
proxy such as CloudFront, verify the event's source IP semantics before changing this
boundary.

All API routes share a per-IP limit of 300 requests per 15 minutes. Existing stricter
authentication and translation limits remain in effect. Production stores counters
in the existing MySQL database, sharing them across Lambda instances without adding
a separate AWS storage service. Before deploying to an existing database, apply
`migrations/20261218_add_api_rate_limit_counter_table.sql`; fresh installations get
the table from `database.sql`. The Lambda uses its existing MySQL credentials.
Database errors fail requests closed rather than falling back to per-instance memory.

Authentication message sends also have a shared limit of 5 attempts per
15 minutes for each phone number or email address. This covers mobile Parent OTP
login and SMS password recovery, mobile Student temporary-password email and
password-recovery email, and Admin Panel password-recovery email. Identifier
buckets are normalized and keyed with a digest; raw phone numbers
and email addresses are not used as stored rate-limit keys. These limits are
additional to the existing IP-based authentication limits. Message-send endpoints
return generic responses so account existence is not disclosed.

Paginated APIs return at most 100 records per page; a requested `perPage` above 100
is reduced to 100. Oversized ID-list requests are rejected, and selected
non-paginated lists and CSV exports reject results exceeding 100 records rather
than returning an unbounded or partial list. Related-record collections are also
bounded. JSON and URL-encoded bodies are limited to 1 MB, and the total request
body is limited to 12 MB. Image and CSV uploads retain a 10 MB per-file maximum
and also limit multipart fields and parts. API Gateway may enforce a lower maximum
request size. CORS preflight `OPTIONS` requests are excluded from the global rate
limit; other endpoints, including `/health`, are covered.

5. **Install Dependencies**: Run the following command to install the required dependencies:

```shell
npm install
```

6. **Run the Server**:
Run the following command to start the server:

```shell
npm run dev
```

#### School (tenant) isolation

Every Student, Parent, StudentGroup and Post belongs to one school. IDs sent by an
admin are checked against the admin's `school_id` before any relationship is
created or changed (`src/utils/tenant-guard.ts`). An ID of another school is
answered exactly like a missing one (`404 student_not_found`, `parent_not_found`
or `group_not_found`) and nothing is written. Repository methods that link records
(`attachStudents`, `addStudents`, `attachParents`, `addParents`,
`insertPostStudents`, ...) take a mandatory `schoolId` and insert with
`INSERT ... SELECT` joins on `school_id`, so foreign IDs are never linked even if a
caller skips the check. CSV and Kintone imports only match `student_number` within
the admin's school.

#### Tests

```shell
npm test
```

Unit tests mock the database. The cross-tenant integration tests in
`tests/integration` run against a real MySQL/MariaDB database and are skipped
unless `INTEGRATION_DB=1`. They wipe and re-seed the tables, so the database name
must end in `_test` or `_it`. Load `database.sql` into it first (rename the
database in the file; MariaDB also needs the MySQL-only `VISIBLE` index keyword
removed), then run:

```shell
INTEGRATION_DB=1 DB_HOST=127.0.0.1 DB_PORT=3306 DB_USER=... DB_PASSWORD=... \
DB_NAME=parents_it DB_DATABASE=parents_it npx jest tests/integration
```
