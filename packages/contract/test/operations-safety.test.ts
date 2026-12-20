import { describe, expect, it } from "vitest";
import {
  applyDraftOperations,
  createPresetSource,
  validateProjectSource,
  type DraftOperation,
  type StyleflowProjectSource,
} from "../src";

const apply = (source: StyleflowProjectSource, ...operations: DraftOperation[]) =>
  applyDraftOperations(source, operations);

describe("delete operations refuse unsafe replacements", () => {
  const source = createPresetSource();

  it.each<[string, DraftOperation]>([
    [
      "intensity",
      {
        type: "delete-intensity-level",
        toneId: "main",
        levelId: "strong-2",
        replacementLevelId: "strong-9",
      },
    ],
    [
      "recipe",
      {
        type: "delete-interaction-recipe",
        recipeId: "primary-default",
        replacementRecipeId: "missing",
      },
    ],
    [
      "scale entry",
      {
        type: "delete-layout-scale-entry",
        scale: "gap",
        entryId: "xl",
        replacementEntryId: "missing",
      },
    ],
    [
      "font slot",
      { type: "delete-font-slot", fontSlotId: "mono", replacementFontSlotId: "missing" },
    ],
    ["type", { type: "delete-typography-type", typeId: "code", replacementTypeId: "missing" }],
    [
      "variant",
      {
        type: "delete-typography-variant",
        typeId: "body",
        variantId: "lg",
        replacementVariantId: "xl",
      },
    ],
    [
      "weight",
      { type: "delete-typography-weight", weightId: "light", replacementWeightId: "missing" },
    ],
    ["parent theme", { type: "delete-theme", themeId: "light", reparentChildrenTo: "missing" }],
  ])("rejects an unknown replacement %s", (kind, operation) => {
    expect(() => apply(source, operation)).toThrow(`Unknown replacement ${kind}`);
  });

  it.each<[string, DraftOperation]>([
    [
      "intensity",
      {
        type: "delete-intensity-level",
        toneId: "main",
        levelId: "strong-2",
        replacementLevelId: "strong-2",
      },
    ],
    [
      "recipe",
      {
        type: "delete-interaction-recipe",
        recipeId: "primary-default",
        replacementRecipeId: "primary-default",
      },
    ],
    [
      "scale entry",
      { type: "delete-layout-scale-entry", scale: "gap", entryId: "xl", replacementEntryId: "xl" },
    ],
    ["font slot", { type: "delete-font-slot", fontSlotId: "mono", replacementFontSlotId: "mono" }],
    ["type", { type: "delete-typography-type", typeId: "code", replacementTypeId: "code" }],
    [
      "variant",
      {
        type: "delete-typography-variant",
        typeId: "body",
        variantId: "lg",
        replacementVariantId: "lg",
      },
    ],
    [
      "weight",
      { type: "delete-typography-weight", weightId: "light", replacementWeightId: "light" },
    ],
    ["parent theme", { type: "delete-theme", themeId: "dark", reparentChildrenTo: "dark" }],
  ])("rejects a %s replaced by itself", (kind, operation) => {
    expect(() => apply(source, operation)).toThrow(`Choose a replacement ${kind} other than`);
  });
});

describe("intensity deletion", () => {
  it("only removes the outermost level of a side", () => {
    expect(() =>
      apply(createPresetSource(), {
        type: "delete-intensity-level",
        toneId: "main",
        levelId: "soft-1",
        replacementLevelId: "base",
      }),
    ).toThrow('Only the outermost soft intensity can be deleted; delete "soft-2" first');
  });

  it("remaps whole references only and keeps the replacement's own override", () => {
    const source = createPresetSource();
    const dark = source.themes.find((theme) => theme.id === "dark")!;
    dark.tokenOverrides["color.main.strong-1"] = "oklch(0.5 0.1 250)";
    dark.tokenOverrides["color.main.strong-2"] = "oklch(0.2 0.1 250)";
    // A longer ID sharing the prefix must survive untouched.
    dark.tokenOverrides["color.main.strong-20"] = "oklch(0.1 0.1 250)";
    const next = apply(source, {
      type: "delete-intensity-level",
      toneId: "main",
      levelId: "strong-2",
      replacementLevelId: "strong-1",
    });
    const overrides = next.themes.find((theme) => theme.id === "dark")!.tokenOverrides;
    expect(overrides["color.main.strong-1"]).toBe("oklch(0.5 0.1 250)");
    expect(overrides["color.main.strong-20"]).toBe("oklch(0.1 0.1 250)");
    expect(JSON.stringify(next)).not.toContain('"color.main.strong-2"');
  });

  it("is deleted directly when only its own surface and on-color use it", () => {
    const source = createPresetSource();
    const next = apply(source, {
      type: "upsert-intensity-level",
      toneId: "main",
      level: { id: "strong-3", label: "Strong 3", order: 5, status: "active" },
    });
    const removed = apply(next, {
      type: "delete-intensity-level",
      toneId: "main",
      levelId: "strong-3",
    });
    expect(removed.colors.intensityProfiles[0]!.levels.map((level) => level.id)).not.toContain(
      "strong-3",
    );
  });
});

describe("tone deletion", () => {
  it("requires a replacement tone that has every intensity referenced elsewhere", () => {
    let source = apply(createPresetSource(), {
      type: "upsert-intensity-level",
      toneId: "neutral",
      level: { id: "soft-3", label: "Soft 3", order: 0, status: "active" },
    });
    const surface = source.colors.surfaces.find(
      (item) => item.toneId === "main" && item.intensity === "base",
    )!;
    source = apply(source, {
      type: "set-surface-recipe",
      recipe: {
        ...surface,
        backgrounds: { ...surface.backgrounds, raised: "color.neutral.soft-3" },
      },
    });
    expect(() =>
      apply(source, { type: "delete-color-ramp", toneId: "neutral", replacementToneId: "accent" }),
    ).toThrow(
      'Replacement tone "accent" has no "soft-3" intensity used by references to "neutral"',
    );
  });
});

describe("theme deletion", () => {
  it("never reparents children under one of their own descendants", () => {
    const source = apply(createPresetSource(), {
      type: "upsert-theme",
      theme: {
        ...createPresetSource().themes.find((theme) => theme.id === "dark")!,
        id: "dimmed",
        label: "Dimmed",
        parentId: "high-contrast",
      },
    });
    expect(() =>
      apply(source, { type: "delete-theme", themeId: "dark", reparentChildrenTo: "dimmed" }),
    ).toThrow('Theme "dimmed" descends from "dark"');
    const next = apply(source, {
      type: "delete-theme",
      themeId: "dark",
      reparentChildrenTo: "light",
    });
    expect(next.themes.find((theme) => theme.id === "high-contrast")?.parentId).toBe("light");
  });
});

describe("typography references include tag mappings", () => {
  it("refuses to orphan a tag mapping when a type has no recipes", () => {
    const source = createPresetSource();
    source.typography.recipes = source.typography.recipes.filter(
      (recipe) => recipe.tyId !== "code",
    );
    expect(source.typography.tagMappings.some((mapping) => mapping.tyId === "code")).toBe(true);
    expect(() => apply(source, { type: "delete-typography-type", typeId: "code" })).toThrow(
      'Type "code" is referenced',
    );
  });
});

describe("theme overrides", () => {
  it("rejects overriding a token that does not exist but still clears orphans", () => {
    const source = createPresetSource();
    expect(() =>
      apply(source, {
        type: "set-theme-override",
        themeId: "light",
        tokenRef: "color.missing.base",
        value: "oklch(0.5 0.1 250)",
      }),
    ).toThrow('Token "color.missing.base" does not exist');
    source.themes[0]!.tokenOverrides["color.missing.base"] = "oklch(0.5 0.1 250)";
    const cleared = apply(source, {
      type: "set-theme-override",
      themeId: "light",
      tokenRef: "color.missing.base",
      value: null,
    });
    expect(cleared.themes[0]!.tokenOverrides["color.missing.base"]).toBeUndefined();
    expect(() =>
      apply(source, {
        type: "set-theme-override",
        themeId: "light",
        tokenRef: "color.main.500",
        value: "oklch(0.5 0.1 250)",
      }),
    ).not.toThrow();
  });
});

describe("weight deletion", () => {
  it("keeps enabled weights unique when the replacement is already enabled", () => {
    const next = apply(createPresetSource(), {
      type: "delete-typography-weight",
      weightId: "light",
      replacementWeightId: "default",
    });
    for (const type of next.typography.types)
      expect(new Set(type.enabledWeightIds).size).toBe(type.enabledWeightIds.length);
    expect(validateProjectSource(next).valid).toBe(true);
  });
});
