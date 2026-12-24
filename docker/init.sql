\set app_password `cat /run/agentflow/db-password`
CREATE ROLE agentflow LOGIN PASSWORD :'app_password';
ALTER DATABASE agentflow OWNER TO agentflow;
