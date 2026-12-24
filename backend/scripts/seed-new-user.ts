import bcrypt from "bcryptjs";
import { v4 as uuid } from "uuid";
import * as db from "../src/dynamodb.js";

async function main() {
  const email = process.env.NEW_USER_EMAIL || "demo@whizunik.com";
  const password = process.env.NEW_USER_PASSWORD || "Demo@1234";
  const companyName = process.env.NEW_USER_COMPANY || "Demo Company";
  const contactName = process.env.NEW_USER_CONTACT || "Demo User";

  const normalizedEmail = email.trim().toLowerCase();
  const id = uuid();
  const now = new Date().toISOString();
  const passwordHash = await bcrypt.hash(password, 12);

  const user = {
    pk: `USER#${id}`,
    sk: `USER#${id}`,
    gsi1pk: `CLIENT#${id}`,
    gsi1sk: `User#${now}`,
    gsi2pk: "User",
    gsi2sk: `User#${id}`,
    entityType: "User",
    id,
    email: normalizedEmail,
    passwordHash,
    companyName,
    contactName: contactName || null,
    photoUrl: null,
    address: null,
    phone: null,
    roles: ["client"],
    reportingManagerId: null,
    createdAt: now,
    updatedAt: now,
  };

  await db.putItem(user);
  console.log("Created user:", id);

  const emailPointer = {
    pk: `USEREMAIL#${normalizedEmail}`,
    sk: `USEREMAIL#${normalizedEmail}`,
    entityType: "UserEmail",
    userId: id,
    email: normalizedEmail,
  };
  await db.putItemIfAbsent(emailPointer);
  console.log("Created email pointer:", normalizedEmail);

  console.log("\n=== NEW USER CREATED ===");
  console.log("Email:", normalizedEmail);
  console.log("Password:", password);
  console.log("Company:", companyName);
  console.log("Contact:", contactName);
  console.log("UserId:", id);
  console.log("Role: client");
  console.log("\nThis account uses its own clientId (CLIENT#" + id + ") so all its data is separate and fresh.");
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
