-- Add optional reusable defaults and a saved footer to branded messages.
-- Existing rows retain default branding through the renderer when footer is null.
alter table public.sh_email_templates
  add column if not exists field_defaults jsonb not null default '{}'::jsonb
    check (jsonb_typeof(field_defaults) = 'object'),
  add column if not exists footer text check (char_length(footer) <= 4000);
alter table public.sh_email_jobs
  add column if not exists footer text check (char_length(footer) <= 4000);
