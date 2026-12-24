import * as db from "../src/dynamodb.js";

const USER_ID = process.env.SEED_CLIENT_ID || "44fe23a0-af9f-40d1-b9a3-87fde23a72e8";

async function main() {
  const item = await db.getItem(`USER#${USER_ID}`);
  if (!item) {
    console.error(`User ${USER_ID} not found`);
    process.exit(1);
  }

  const currentRoles: string[] = item.roles || [];
  if (currentRoles.includes("factor_admin")) {
    console.log("User already has factor_admin role");
    process.exit(0);
  }

  const newRoles = [...new Set([...currentRoles, "factor_admin"])];
  const result = await db.updateItem(`USER#${USER_ID}`, `USER#${USER_ID}`, {
    roles: newRoles,
    updatedAt: db.nowISO(),
  });
  console.log(`Updated user ${USER_ID} roles:`, currentRoles, "→", newRoles);
  console.log("Result:", result);
}

main().catch((err) => {
  console.error("Failed to update user role:", err);
  process.exit(1);
});
