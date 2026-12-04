// Applies the multi-category meal migration from the configured database.
// Usage: node scripts/run_multi_meal_categories_migration.mjs
import fs from "node:fs";
import db from "../config/db.js";

function splitSqlStatements(sql) {
    const statements = [];
    let current = "";
    let quote = null;
    let escaped = false;

    for (const character of sql) {
        if (quote) {
            current += character;
            if (escaped) {
                escaped = false;
            } else if (character === "\\") {
                escaped = true;
            } else if (character === quote) {
                quote = null;
            }
        } else if (character === "'" || character === '"') {
            quote = character;
            current += character;
        } else if (character === ";") {
            if (current.trim()) statements.push(current.trim());
            current = "";
        } else {
            current += character;
        }
    }

    if (current.trim()) statements.push(current.trim());
    return statements;
}

function removeSqlLineComments(sql) {
    return sql.replace(/^\s*--.*$/gm, "");
}

async function run() {
    const migrationPath = new URL(
        "../database/migrations/20260908_add_multi_meal_categories.sql",
        import.meta.url
    );
    const statements = splitSqlStatements(
        removeSqlLineComments(fs.readFileSync(migrationPath, "utf8"))
    );
    let connection;

    try {
        connection = await db.promise().getConnection();
        for (let index = 0; index < statements.length; index += 1) {
            await connection.query(statements[index]);
            console.log(`Statement ${index + 1}/${statements.length} applied.`);
        }

        const [categories] = await connection.query(
            "SELECT COUNT(*) AS count FROM meal_categories WHERE is_active = TRUE"
        );
        const [mappings] = await connection.query(
            "SELECT COUNT(*) AS count FROM meal_category_map"
        );
        console.log(`Active categories: ${categories[0].count}`);
        console.log(`Meal-category mappings: ${mappings[0].count}`);
        console.log("Multi-meal categories migration complete.");
    } catch (error) {
        console.error(`Migration failed: ${error.code || "unknown_error"}`);
        console.error(error.message);
        process.exitCode = 1;
    } finally {
        if (connection) connection.release();
        await db.promise().end();
    }
}

run();
