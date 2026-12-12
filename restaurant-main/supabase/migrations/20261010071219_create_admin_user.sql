/*
# Admin user (credentials intentionally NOT stored in this repo)

An earlier version of this migration created an admin account with a hardcoded,
publicly visible email and password. That has been removed.

If you already applied the old version to a database, that account still exists
with the old password. Change it immediately:
  Supabase Dashboard -> Authentication -> Users -> admin@restaurant.com
  -> "Send password recovery" or "Update password" (or delete the user).

To create an admin now:
  1. Supabase Dashboard -> Authentication -> Users -> Add user (use a strong, unique password).
  2. Run supabase/manual/grant_admin.sql in the SQL editor with that email.
*/

SELECT 1;
