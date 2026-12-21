import { config } from "../config.js";
import { pool } from "../db.js";
import { hashPassword, MIN_PASSWORD_LENGTH } from "./passwords.js";

/** Creates the first Administrator from ADMIN_USERNAME / ADMIN_PASSWORD when there are no users. */
export async function bootstrapAdmin(): Promise<void> {
  const { rows } = await pool.query<{ count: string }>("SELECT count(*) FROM users");
  if (Number(rows[0].count) > 0) return;

  const password = config.adminPassword;
  if (password.length < MIN_PASSWORD_LENGTH || password === "change-me") {
    console.warn(
      `No users exist. Set ADMIN_PASSWORD (at least ${MIN_PASSWORD_LENGTH} characters) and restart to create the first Administrator.`,
    );
    return;
  }
  await pool.query(
    `INSERT INTO users (username, password_hash, user_type_id)
     SELECT $1, $2, id FROM user_types WHERE is_administrator`,
    [config.adminUsername, await hashPassword(password)],
  );
  console.log(`Created Administrator "${config.adminUsername}". You can now remove ADMIN_PASSWORD from .env.`);
}
