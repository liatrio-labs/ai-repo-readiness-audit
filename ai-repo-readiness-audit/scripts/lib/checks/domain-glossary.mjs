import { at, q, verdict } from "../verdicts/helpers.mjs";
import { GLOSSARY_TIP } from "./lib/size-bands.mjs";

export const check = {
  id: "domain-glossary",

  needs: ["agents_md_signals"],
  inputs: ["agents_md_signals.glossary"],
  score: ({ briefing: a, agents_md_signals: { glossary: g } }) => {
    const tip = GLOSSARY_TIP;
    if (!g)
      return verdict(
        "N/A",
        `No glossary/terminology heading in ${a.actual_name} or its referenced docs; a glossary is optional.`,
        tip,
      );
    const evidence = `${at(g.file, g.line)} ${q(g.heading)}: ${g.terms} term${g.terms === 1 ? "" : "s"}.`;
    if (g.terms >= 1) return verdict("Pass", evidence);
    return verdict(
      "N/A",
      `${evidence.slice(0, -1)}; a glossary is optional.`,
      tip,
    );
  },
};
