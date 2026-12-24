#!/bin/sh
# PostgreSQL 初次初始化，运行服务只读取需要的凭据。
psql -v ON_ERROR_STOP=1 -U ioa -d ioa <<'SQL'
\getenv migrate MIGRATE_PASSWORD
\getenv api API_PASSWORD
\getenv worker WORKER_PASSWORD
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON DATABASE ioa FROM PUBLIC;
CREATE ROLE ioa_migrate LOGIN PASSWORD :'migrate';
CREATE ROLE ioa_api LOGIN PASSWORD :'api';
CREATE ROLE ioa_worker LOGIN PASSWORD :'worker';
GRANT CREATE ON DATABASE ioa TO ioa_migrate;
GRANT USAGE, CREATE ON SCHEMA public TO ioa_migrate;
SQL
