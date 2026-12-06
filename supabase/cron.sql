-- Calls SocialFlow's worker once a minute from the database, for deployments
-- where the host cannot (Vercel's Hobby plan runs cron jobs once a day at most).
--
-- Run this once in the Supabase SQL editor, after replacing the two
-- placeholders below. It uses the pg_cron and pg_net extensions, both
-- available on every Supabase project.
--
-- To stop it later:  select cron.unschedule('socialflow-tick');

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Keep the secret out of the job definition: store it in Vault and read it at call time.
select vault.create_secret('REPLACE_WITH_YOUR_CRON_SECRET', 'socialflow_cron_secret');

select cron.schedule(
  'socialflow-tick',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://REPLACE_WITH_YOUR_APP_DOMAIN/api/cron/tick',
    headers := jsonb_build_object(
      'Authorization',
      'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'socialflow_cron_secret')
    ),
    timeout_milliseconds := 55000
  );
  $$
);
