import fs from "node:fs";
import path from "node:path";

function titleCase(str: string): string {
  return str
    .split(/[-_ ]+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function parseArgs(): {
  name: string;
  displayName: string;
  description: string;
  category: string;
  targetDir: string;
} {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    console.log(`
Lumi Add-on Scaffolder (Redbot-style Cog / Add-on Generator)

Usage:
  bun run addon:create <name> [options]

Options:
  --display="<name>"    Human-readable display name (default: Title Case of name)
  --desc="<text>"       Brief description (default: "A custom add-on for Lumi v2.")
  --category="<cat>"    Category name (default: "Add-ons")
  --dir="<path>"        Output directory (default: "data/addons/<name>")

Examples:
  bun run addon:create welcome-banner
  bun run addon:create poll-master --display="Poll Master" --dir="../lumi-addons/poll-master"
`);
    process.exit(args.length === 0 ? 1 : 0);
  }

  const rawName = args[0]!.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  let displayName = titleCase(rawName);
  let description = `A custom add-on for Lumi v2.`;
  let category = "Add-ons";
  let targetDir = path.resolve("data/addons", rawName);

  for (const arg of args.slice(1)) {
    if (arg.startsWith("--display="))
      displayName = arg.slice("--display=".length);
    else if (arg.startsWith("--desc="))
      description = arg.slice("--desc=".length);
    else if (arg.startsWith("--category="))
      category = arg.slice("--category=".length);
    else if (arg.startsWith("--dir="))
      targetDir = path.resolve(arg.slice("--dir=".length));
  }

  return { name: rawName, displayName, description, category, targetDir };
}

function main(): void {
  const { name, displayName, description, category, targetDir } = parseArgs();

  if (fs.existsSync(targetDir)) {
    console.error(
      `Error: Destination directory "${targetDir}" already exists.`,
    );
    process.exit(1);
  }

  fs.mkdirSync(path.join(targetDir, "tests"), { recursive: true });

  const manifest = {
    apiVersion: 2,
    name,
    displayName,
    emoji: "🔌",
    description,
    version: "1.0.0",
    category,
    entry: "index.ts",
    endUserDataStatement: `This module stores configuration per guild. No personal user data is persisted.`,
    configFields: [
      {
        key: "logChannelId",
        label: "Log channel",
        type: "channel",
        description: `Where ${displayName} posts updates.`,
        required: false,
      },
    ],
  };

  fs.writeFileSync(
    path.join(targetDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );

  const indexSource = `import { defineModule } from "@lumi/module-kit";
import { ephemeralCard, makeInfoCard } from "@lumi/ui";
import { SlashCommandBuilder } from "discord.js";

export default defineModule({
  name: "${name}",
  displayName: "${displayName}",
  emoji: "🔌",
  description: "${description}",
  version: "1.0.0",
  config: null,
  commands: [
    {
      data: new SlashCommandBuilder()
        .setName("${name}")
        .setDescription("Interact with ${displayName}"),
      async execute(interaction, services) {
        const guildId = interaction.guildId;
        if (guildId && !services.modules.isEnabled(guildId, "${name}")) {
          await interaction.reply(
            ephemeralCard(
              makeInfoCard(
                "Module disabled",
                "${displayName} is disabled in this server.",
              ),
            ),
          );
          return;
        }

        await interaction.reply(
          ephemeralCard(
            makeInfoCard("Hello", "Hello from ${displayName}!"),
          ),
        );
      },
    },
  ],
  listeners: [],
  tasks: [],
  async onLoad(services) {
    services.observability.logger.info("${displayName} loaded.");
    return [];
  },
  async onUnload(services) {
    services.observability.logger.info("${displayName} unloaded.");
  },
});
`;
  fs.writeFileSync(path.join(targetDir, "index.ts"), indexSource);

  const readmeSource = `# ${displayName}

${description}

## Features

- Slash command \`/${name}\`
- Guild toggle through \`GuildModule\`
- Config fields declared in \`manifest.configFields\`

## Local development

1. Validate: \`bun run addon:validate ${targetDir}\`
2. Copy the directory into Lumi's \`data/addons/${name}\` (discovery skips symlinks)
3. Reload a running bot: \`/owner reload module:${name}\`
`;
  fs.writeFileSync(path.join(targetDir, "README.md"), readmeSource);

  const testSource = `import { describe, expect, it } from "vitest";
import mod from "../index.js";

describe("${name} add-on", () => {
  it("exports a valid module definition matching manifest", () => {
    expect(mod.name).toBe("${name}");
    expect(mod.commands).toBeDefined();
    expect(mod.commands.length).toBeGreaterThan(0);
    expect(mod.listeners.length).toBe(0);
  });
});
`;
  fs.writeFileSync(
    path.join(targetDir, "tests", `${name}.test.ts`),
    testSource,
  );

  console.log(`
🎉 Successfully scaffolded add-on "${displayName}" in:
   ${targetDir}

Next Steps:
  1. Inspect index.ts and manifest.json
  2. Validate: bun run addon:validate "${targetDir}"
  3. Copy it to data/addons/${name} so discovery can see it
  4. Reload a running bot: /owner reload module:${name}
`);
}

main();
