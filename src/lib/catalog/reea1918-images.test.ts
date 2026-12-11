/**
 * The broken-image repairs (REEA-1918): re-queue Sephora's red-X photos and
 * mark Taw9eel's grey-"9" placeholder rows as "no image".
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";

let db: PgliteDb;

const MIGRATION = readdirSync(join(process.cwd(), "db/migrations")).find((file) =>
  /_image_repairs\.sql$/.test(file),
);

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);

  const retailer = async (slug: string, name: string) =>
    (
      await db.query<{ id: string }>(
        `insert into retailers (slug, name, base_url, source_kind, politeness)
         values ($1, $2, 'https://example.kw', 'sitemap', '{}') returning id`,
        [slug, name],
      )
    ).rows[0].id;
  const sephora = await retailer("sephora-kw", "Sephora Kuwait");
  const taw9eel = await retailer("taw9eel", "Taw9eel");
  const product = async (slug: string) =>
    (
      await db.query<{ id: string }>(
        "insert into products (slug, title_en) values ($1, $1) returning id",
        [slug],
      )
    ).rows[0].id;
  const sephoraProduct = await product("sephora-product");
  const tawProduct = await product("taw9eel-product");

  const image = async (
    retailerId: string,
    productId: string,
    sourceUrl: string,
    status: string,
    sha: string | null,
  ) => {
    await db.query(
      `insert into images (product_id, retailer_id, source_url, position, status, sha, stored_path, renditions)
       values ($1, $2, $3, 0, $4, $5, $5, '{"640": 1234}'::jsonb)`,
      [productId, retailerId, sourceUrl, status, sha],
    );
  };

  await image(
    sephora,
    sephoraProduct,
    "https://bkwk-prd.my.commercecloud.salesforce.com/on/demandware.static/-/Sites-masterCatalog_Sephora/default/x/images/hi-res/SKU/SKU_1/1_swatch.jpeg",
    "stored",
    "1c53772285052e52bb7c12ad46a85a55",
  );
  await image(
    taw9eel,
    tawProduct,
    "https://cdn.taw9eel.com/media/catalog/product/cache/2/small_image/220x/placeholder/default/Taw9eel_1.png",
    "stored",
    "bd5f01ce9763492d0f8ba1804f602c04",
  );
  await image(
    taw9eel,
    tawProduct,
    "https://cdn.taw9eel.com/media/catalog/product/cache/2/image/real.jpg",
    "stored",
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  );

  expect(MIGRATION).toBeDefined();
  await db.exec(readFileSync(join(process.cwd(), "db/migrations", MIGRATION as string), "utf8"));
});

afterAll(async () => {
  await db.close();
});

describe("broken-image repairs", () => {
  it("re-queues Sephora's stored photos for the image-service host", async () => {
    const { rows } = await db.query<{
      status: string;
      sha: string | null;
      stored_path: string | null;
      attempts: number;
    }>(
      `select i.status, i.sha, i.stored_path, i.attempts
         from images i join retailers r on r.id = i.retailer_id
        where r.slug = 'sephora-kw'`,
    );
    expect(rows).toEqual([{ status: "pending", sha: null, stored_path: null, attempts: 0 }]);
  });

  it("marks the Taw9eel placeholder row as no image and keeps the real photo", async () => {
    const { rows } = await db.query<{ source_url: string; status: string; last_error: string | null }>(
      `select source_url, status, last_error from images order by source_url`,
    );
    const placeholder = rows.find((row) => row.source_url.includes("/placeholder/"));
    const real = rows.find((row) => row.source_url.endsWith("real.jpg"));
    expect(placeholder).toEqual({
      source_url:
        "https://cdn.taw9eel.com/media/catalog/product/cache/2/small_image/220x/placeholder/default/Taw9eel_1.png",
      status: "failed",
      last_error: "placeholder",
    });
    expect(real?.status).toBe("stored");
  });

  it("moves Sephora's stored photo URL to the image-service host", async () => {
    const host = readdirSync(join(process.cwd(), "db/migrations")).find((file) =>
      /_sephora_image_host\.sql$/.test(file),
    );
    expect(host).toBeDefined();
    await db.exec(readFileSync(join(process.cwd(), "db/migrations", host as string), "utf8"));
    const { rows } = await db.query<{ source_url: string; status: string }>(
      `select i.source_url, i.status
         from images i join retailers r on r.id = i.retailer_id
        where r.slug = 'sephora-kw'`,
    );
    expect(rows).toEqual([
      {
        source_url:
          "https://img-product.sephora.me/dw/image/v2/BKWK_PRD/on/demandware.static/-/Sites-masterCatalog_Sephora/default/x/images/hi-res/SKU/SKU_1/1_swatch.jpeg",
        status: "pending",
      },
    ]);
  });
});
