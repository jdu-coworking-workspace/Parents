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
RATE_LIMIT_DYNAMODB_TABLE="parents-api-rate-limits"

```

4. **Environment "Variables**":

- `PORT`: The port number on which the server will run.
- `HOST`: The host of the MySQL database.
- `DATABASE`: The name of the MySQL database.
- `DB_PORT`: The port of the MySQL database.
- `USER`: The username of the MySQL database.
- `PASSWORD`: The password of the MySQL database.
- `PER_PAGE`: The number of items to display per page.
- `RATE_LIMIT_DYNAMODB_TABLE`: DynamoDB table used to share API rate-limit counters between Lambda instances. Required in production.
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
authentication and translation limits remain in effect. Production uses the
`RATE_LIMIT_DYNAMODB_TABLE` table so counters are shared across Lambda instances.
Provision it in `SERVICE_REGION` with a String partition key named `id` and enable
TTL on the Number attribute named `expiresAt`. The Lambda execution role needs
`dynamodb:GetItem`, `dynamodb:UpdateItem`, and `dynamodb:DeleteItem` on that table.
The application fails fast in production when the table name is missing and fails
requests closed if the shared store cannot update a counter; it does not fall back
to per-instance memory in production.

Example table setup (run once with an operator identity authorized to create tables
and configure TTL):

```shell
aws dynamodb create-table \
  --table-name parents-api-rate-limits \
  --attribute-definitions AttributeName=id,AttributeType=S \
  --key-schema AttributeName=id,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST \
  --region "$SERVICE_REGION"

aws dynamodb update-time-to-live \
  --table-name parents-api-rate-limits \
  --time-to-live-specification Enabled=true,AttributeName=expiresAt \
  --region "$SERVICE_REGION"
```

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
