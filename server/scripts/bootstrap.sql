-- Run once as a PostgreSQL administrator after installing PostgreSQL.
-- Set the APP_PASSWORD environment variable before running this file.
-- Example:
--   $env:APP_PASSWORD = 'choose-a-local-password'
--   & 'C:\Program Files\PostgreSQL\18\bin\psql.exe' -U postgres -h localhost -f scripts/bootstrap.sql

\set ON_ERROR_STOP on
\getenv app_password APP_PASSWORD

CREATE ROLE pingwatch_app LOGIN PASSWORD :'app_password';
CREATE DATABASE pingwatch OWNER pingwatch_app;
