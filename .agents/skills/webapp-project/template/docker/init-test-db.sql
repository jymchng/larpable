-- Runs once on first container start: the test suite gets its own database so
-- a migration or truncation can never destroy development data.
CREATE DATABASE webapp_test OWNER postgres;
