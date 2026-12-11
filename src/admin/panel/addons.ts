import { errorMessage } from "@lumi/module-kit";
import { isBotOwner } from "@lumi/permits";
import { ephemeralCard, makeErrorCard, makeInfoCard } from "@lumi/ui";
import type { BotServices } from "../../core/contracts.js";
import {
  type AddonView,
  addRepoModal,
  formatCommit,
  formatInterval,
  renderAddonPanel,
} from "./addonViews.js";
import {
  cut,
  type PanelInteraction,
  replyEphemeralError,
  showPanel,
} from "./common.js";
import { toggleModule } from "./moduleActions.js";

async function show(
  interaction: PanelInteraction,
  services: BotServices,
  view: AddonView,
  notice?: string,
): Promise<void> {
  await showPanel(interaction, () =>
    renderAddonPanel(interaction, services, view, notice),
  );
}

async function showProgress(
  interaction: PanelInteraction,
  title: string,
  body: string,
): Promise<void> {
  await interaction.editReply(
    makeInfoCard(title, [
      body,
      "-# This can take a minute. The panel refreshes when it finishes.",
    ]),
  );
}

export async function handleAddonInteraction(
  interaction: PanelInteraction,
  services: BotServices,
): Promise<boolean> {
  const id = interaction.customId;
  if (id !== "lumi:addon" && !id.startsWith("lumi:addon:")) return false;

  if (!isBotOwner(interaction.user.id)) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard(
          "Bot owners only",
          "Only bot owners can manage add-ons.",
        ),
      ),
    );
    return true;
  }

  const ownerId = interaction.message?.interactionMetadata?.user.id;
  if (ownerId !== undefined && ownerId !== interaction.user.id) {
    await interaction.reply(
      ephemeralCard(
        makeErrorCard("Add-ons", "This panel belongs to another user.", {
          footer: "Run `/lumi` to open your own panel",
        }),
      ),
    );
    return true;
  }

  const [, , action, target, extra, extra2] = id.split(":");

  try {
    switch (action) {
      case undefined:
      case "home":
        await show(interaction, services, { kind: "home" });
        return true;
      case "repos":
        await show(interaction, services, { kind: "repos" });
        return true;
      case "installed":
        await show(interaction, services, { kind: "installed" });
        return true;
      case "auto":
        await show(interaction, services, { kind: "auto" });
        return true;
      case "repo": {
        if (!interaction.isStringSelectMenu()) return true;
        await show(interaction, services, {
          kind: "repo",
          name: interaction.values[0]!,
        });
        return true;
      }
      case "view": {
        if (!target) return false;
        await show(interaction, services, { kind: "repo", name: target });
        return true;
      }
      case "browse": {
        if (!target) return false;
        await show(interaction, services, {
          kind: "browse",
          name: target,
          page: Number(extra2) || Number(extra) || 0,
        });
        return true;
      }
      case "manage": {
        if (!interaction.isStringSelectMenu()) return true;
        await show(interaction, services, {
          kind: "manage",
          name: interaction.values[0]!,
        });
        return true;
      }
      case "manageone": {
        if (!target) return false;
        await show(interaction, services, { kind: "manage", name: target });
        return true;
      }
      case "addrepo":
        if (!interaction.isButton()) return true;
        await interaction.showModal(addRepoModal());
        return true;
      case "addrepomodal": {
        if (!interaction.isModalSubmit()) return true;
        const name = interaction.fields
          .getTextInputValue("name")
          .trim()
          .toLowerCase();
        const url = interaction.fields.getTextInputValue("url").trim();
        const branch = interaction.fields.getTextInputValue("branch").trim();
        await interaction.deferUpdate();
        try {
          const repo = await services.addons.addRepo(
            name,
            url,
            branch || undefined,
          );
          await show(
            interaction,
            services,
            { kind: "repo", name: repo.name },
            `Repository ${repo.name} added.`,
          );
        } catch (error) {
          await replyEphemeralError(
            interaction,
            "Repository not added",
            `${errorMessage(error)}\nCheck that the URL is an HTTPS git remote and that the name is not taken.`,
          );
        }
        return true;
      }
      case "update": {
        if (!target) return false;
        await interaction.deferUpdate();
        await showProgress(
          interaction,
          `Updating ${target}`,
          "Fetching the latest commit and reinstalling installed add-ons.",
        );
        const report = await services.addons.updateRepo(target);
        const notice = report.failures.length
          ? `Update rolled back: ${report.failures.length} add-ons failed. ${report.failures
              .slice(0, 2)
              .map((failure) => `${failure.module}: ${failure.error}`)
              .join("; ")}`
          : report.changed
            ? report.updated.length > 0
              ? `Updated ${report.updated.length} add-ons to ${formatCommit(report.newCommit)}.`
              : "Repository moved to the new commit; every add-on is pinned, so nothing reloaded."
            : "Already up to date.";
        await show(
          interaction,
          services,
          { kind: "repo", name: target },
          cut(notice, 500),
        );
        return true;
      }
      case "remove": {
        if (!target) return false;
        await show(interaction, services, { kind: "remove", name: target });
        return true;
      }
      case "removedo": {
        if (!target) return false;
        await interaction.deferUpdate();
        await services.addons.removeRepo(target);
        await show(
          interaction,
          services,
          { kind: "repos" },
          `Repository ${target} removed.`,
        );
        return true;
      }
      case "install": {
        if (!target || !extra) return false;
        await interaction.deferUpdate();
        await showProgress(
          interaction,
          `Installing ${extra}`,
          "Fetching the add-on, validating its manifest, and installing dependencies.",
        );
        const report = await services.addons.install(target, extra);
        const notice =
          report.advisory.length === 0
            ? `Installed ${extra}. No guideline findings.`
            : `Installed ${extra} with ${report.advisory.length} guideline findings: ${report.advisory
                .slice(0, 2)
                .map((finding) => finding.reason)
                .join("; ")}`;
        await show(
          interaction,
          services,
          { kind: "browse", name: target, page: Number(extra2) || 0 },
          cut(notice, 500),
        );
        return true;
      }
      case "uninstall": {
        if (!target) return false;
        await show(interaction, services, { kind: "uninstall", name: target });
        return true;
      }
      case "uninstalldo": {
        if (!target) return false;
        await interaction.deferUpdate();
        await showProgress(
          interaction,
          `Uninstalling ${target}`,
          "Removing the add-on and cleaning up its files.",
        );
        await services.addons.uninstall(target);
        await show(
          interaction,
          services,
          { kind: "installed" },
          `${target} uninstalled.`,
        );
        return true;
      }
      case "toggle": {
        if (!target) return false;
        await interaction.deferUpdate();
        const enabled = await toggleModule(
          services,
          interaction.guildId!,
          target,
        );
        await show(
          interaction,
          services,
          { kind: "manage", name: target },
          `${target} ${enabled ? "disabled" : "enabled"} in this server.`,
        );
        return true;
      }
      case "pin": {
        if (!target) return false;
        await interaction.deferUpdate();
        const addon = (await services.addons.listInstalled()).find(
          (entry) => entry.name === target,
        );
        if (!addon) {
          await replyEphemeralError(
            interaction,
            "Not installed",
            `${target} is not installed. Open Installed to pick another add-on.`,
          );
          return true;
        }
        await services.addons.setPinned(target, !addon.pinned);
        await show(
          interaction,
          services,
          { kind: "manage", name: target },
          `${target} ${addon.pinned ? "unpinned" : "pinned"}.`,
        );
        return true;
      }
      case "autotoggle": {
        await interaction.deferUpdate();
        const state = await services.addons.getAutoUpdate();
        const next = await services.addons.setAutoUpdate({
          enabled: !state.enabled,
        });
        await show(
          interaction,
          services,
          { kind: "auto" },
          `Auto-update ${next.enabled ? "on" : "off"}.`,
        );
        return true;
      }
      case "interval": {
        if (!interaction.isStringSelectMenu()) return true;
        await interaction.deferUpdate();
        const minutes = Number(interaction.values[0]) || 360;
        await services.addons.setAutoUpdate({ intervalMinutes: minutes });
        await show(
          interaction,
          services,
          { kind: "auto" },
          `Updates check every ${formatInterval(minutes)}.`,
        );
        return true;
      }
      default:
        return false;
    }
  } catch (error) {
    await replyEphemeralError(
      interaction,
      "Add-on action failed",
      `${errorMessage(error)}\nNothing else on this page changed.`,
    );
    return true;
  }
}
