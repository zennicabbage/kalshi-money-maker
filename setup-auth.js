const fs = require("fs");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const readline = require("readline/promises");

(async () => {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  try {
    if (fs.existsSync(".env")) {
      throw new Error(".env already exists. Do not overwrite it.");
    }

    const pin = await rl.question("Create a private PIN (6-12 digits): ");

    if (!/^\d{6,12}$/.test(pin)) {
      throw new Error("PIN must contain 6-12 digits.");
    }

    const hash = await bcrypt.hash(pin, 12);
    const secret = crypto.randomBytes(48).toString("hex");

    fs.writeFileSync(
      ".env",
      `PIN_HASH=${hash}\nSESSION_SECRET=${secret}\nNODE_ENV=development\n`,
      { mode: 0o600, flag: "wx" }
    );

    console.log("Private PIN setup complete.");
    console.log("Your PIN is stored as a password hash.");
  } catch (error) {
    console.log(error.message);
  } finally {
    rl.close();
  }
})();
