import { list, verdict } from "../verdicts/helpers.mjs";

export const check = {
  id: "reproducible-workspace",

  needs: ["foundations.workspace"],
  score: ({ foundations: { workspace: w } }) => {
    const full = [
      ...w.devcontainer,
      ...w.nix,
      ...w.cloud_agent,
      ...w.setup_scripts,
      ...w.containers,
    ];
    if (full.length)
      return verdict("Pass", `Reproducible workspace: ${list(full, 3)}.`);
    if (!w.toolchain.length)
      return verdict(
        "N/A",
        "No manifests, build files or source files in a known language (inventory.ecosystems.detected: []).",
      );
    const prod = w.container_prod_only[0];
    if (prod) {
      return {
        ...verdict(
          "Partial",
          `Production Dockerfile ${prod.path} pins ${prod.image ?? "its base image"} and deps, but is production-only (${prod.marker}), so tests can't run in it.`,
          "Add a dev stage to the Dockerfile (FROM … AS dev with the full install), or a compose service that builds it.",
        ),
        confidence: "candidate",
      };
    }
    const fix =
      "Add a .devcontainer/devcontainer.json (or a Dockerfile / compose file, Nix flake, devbox.json or setup script) that installs the toolchain.";
    if (w.version_pins.length) {
      return verdict(
        "Partial",
        `Only version pins: ${list(w.version_pins, 3)}; no devcontainer, Dockerfile/compose, Nix, cloud-agent setup or setup script.`,
        fix,
      );
    }
    return verdict(
      "Fail",
      `Toolchain ${list(w.toolchain, 3)} but no devcontainer, Dockerfile/compose, Nix/devbox, cloud-agent setup, setup script or version pins.`,
      fix,
    );
  },
};
