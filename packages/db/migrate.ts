import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import { required } from "../config";

const pool = new Pool({ connectionString: required("DATABASE_URL"), max: 1 });
try {
  await migrate(drizzle(pool), { migrationsFolder: "packages/db/migrations" });
  console.log("Database migrations applied.");
} finally {
  await pool.end();
}
