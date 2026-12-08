/**
 * Generate `db/migrations/0013_departments.sql` from the ONE department tree
 * (`src/lib/departments.ts`). The migration is generated, not edited by hand,
 * so the database seed and the code registries cannot drift.
 *
 *   node --experimental-strip-types scripts/build-department-seed.ts
 *
 * Re-running is safe: the SQL is idempotent (upsert by slug).
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEPARTMENTS } from "../src/lib/departments.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "db/migrations/0013_departments.sql");

const sqlString = (value: string) => `'${value.replace(/'/g, "''")}'`;

const roots = DEPARTMENTS.map(
  (department) => `  (${sqlString(department.slug)}, ${sqlString(department.name.en)}, ${sqlString(department.name.ar)}, null)`,
).join(",\n");

const children = DEPARTMENTS.flatMap((department) =>
  department.categories.map(
    (category) =>
      `  (${sqlString(category.slug)}, ${sqlString(category.name.en)}, ${sqlString(category.name.ar)}, ${sqlString(department.slug)})`,
  ),
).join(",\n");

const body = `-- Departments (Recovery Plan D1, decided with the user on 2026-12-08).
--
-- GENERATED from src/lib/departments.ts by
--   node --experimental-strip-types scripts/build-department-seed.ts
-- Do not edit by hand; change the source and regenerate.
--
-- Department roots are categories rows with parent_id null. Today's /c/
-- categories become their children; the new children are seeded now for the
-- department pages. Idempotent: re-running refreshes names and parentage
-- without duplicating rows.

insert into categories (slug, name_en, name_ar, parent_id) values
${roots}
on conflict (slug) do update set
  name_en = excluded.name_en,
  name_ar = excluded.name_ar,
  parent_id = null;

insert into categories (slug, name_en, name_ar, parent_id)
select v.slug, v.name_en, v.name_ar, d.id
from (values
${children}
) as v(slug, name_en, name_ar, department_slug)
join categories d on d.slug = v.department_slug
on conflict (slug) do update set
  name_en = excluded.name_en,
  name_ar = excluded.name_ar,
  parent_id = excluded.parent_id;
`;

writeFileSync(OUT, body);
console.log(`build-department-seed: wrote ${path.relative(ROOT, OUT)}`);
