import { compileProject, listCandidateTokenReferences } from "./compiler";
import { contrastRatio, generateColorRamp, renderOklchSource } from "./color";
import { DEFAULT_INTENSITY_LEVELS } from "./preset";
import { completeTypographyGeneratorSettings } from "./typography-generator";
import type {
  ColorRamp,
  DraftOperation,
  IntensityProfile,
  InteractionStateRecipe,
  LayoutProperty,
  LayoutRecipe,
  LayoutScaleName,
  OnColorContract,
  OnColorRolePath,
  RampPosition,
  StyleflowProjectSource,
  TokenReference,
  TypographyRecipe,
} from "./types";
import {
  ANCHOR_POSITIONS,
  BORDER_ROLES,
  FOREGROUND_ROLES,
  INTERACTION_STATES,
  SURFACE_ROLES,
} from "./types";

const PROPERTY_SCALE: Record<LayoutProperty, LayoutScaleName> = {
  gap: "gap",
  paddingInline: "paddingInline",
  paddingBlock: "paddingBlock",
  radius: "radius",
  borderWidth: "stroke",
  containerMaxWidth: "containerWidth",
};

function setRole(
  contract: OnColorContract,
  target: OnColorRolePath,
  tokenRef: TokenReference,
  themeId: string,
  provenance: OnColorContract["provenance"],
): void {
  contract.themeOverrides ??= {};
  const override = (contract.themeOverrides[themeId] ??= { provenance });
  override.provenance = provenance;
  if (target.group === "foreground") {
    override.foreground ??= {};
    override.foreground[target.role] = tokenRef;
  } else {
    override.border ??= {};
    override.border[target.role] = tokenRef;
  }
}

function onColorRolesForTheme(
  contract: OnColorContract,
  themeId: string,
): {
  foreground: OnColorContract["foreground"];
  border: OnColorContract["border"];
} {
  const override = contract.themeOverrides?.[themeId];
  return {
    foreground: { ...contract.foreground, ...override?.foreground },
    border: { ...contract.border, ...override?.border },
  };
}

function assertThemeExists(source: StyleflowProjectSource, themeId: string): void {
  if (!source.themes.some((theme) => theme.id === themeId))
    throw new Error(`Unknown theme "${themeId}"`);
}

function chooseBestCandidate(
  source: StyleflowProjectSource,
  themeId: string,
  backgroundRef: TokenReference,
  target: OnColorRolePath,
): TokenReference | null {
  const compiled = compileProject(source);
  const theme = compiled.themes.find((item) => item.id === themeId);
  if (!theme) throw new Error(`Unknown theme "${themeId}"`);
  const candidates = listCandidateTokenReferences(source);
  let best: { reference: TokenReference; ratio: number } | null = null;
  for (const reference of candidates) {
    const background = theme.tokens[backgroundRef];
    const foreground = theme.tokens[reference];
    const canvasRef = source.themes.find((item) => item.id === theme.id)?.canvasToken;
    const canvas = canvasRef ? theme.tokens[canvasRef] : undefined;
    const ratio =
      !background ||
      !foreground ||
      (!canvas && (background.length === 9 || foreground.length === 9))
        ? 0
        : (contrastRatio(foreground, background, canvas) ?? 0);
    const targetRatio = target.group === "foreground" ? 4.5 : 3;
    const candidatePasses = ratio >= targetRatio;
    const bestPasses = (best?.ratio ?? 0) >= targetRatio;
    if (
      !best ||
      (candidatePasses && !bestPasses) ||
      (candidatePasses === bestPasses && ratio > best.ratio)
    ) {
      best = { reference, ratio };
    }
  }
  return best?.reference ?? null;
}

function orderedLevelIds(source: StyleflowProjectSource, toneId: string): string[] {
  return [...(source.colors.intensityProfiles.find((item) => item.toneId === toneId)?.levels ?? [])]
    .sort((left, right) => left.order - right.order)
    .map((level) => level.id);
}

function relativeReference(
  source: StyleflowProjectSource,
  backgroundRef: TokenReference,
  offset: number,
  toneId?: string,
): TokenReference | null {
  const [, backgroundTone, key] = backgroundRef.split(".");
  const targetTone = toneId ?? backgroundTone;
  if (!targetTone || !key) return null;
  const keys = orderedLevelIds(source, targetTone);
  if (keys.length === 0) return null;
  const sourceIndex = Math.max(0, keys.indexOf(key));
  const nextIndex = Math.max(0, Math.min(keys.length - 1, sourceIndex + offset));
  return `color.${targetTone}.${keys[nextIndex]}` as TokenReference;
}

function interpolateReferences(
  source: StyleflowProjectSource,
  backgroundRefs: TokenReference[],
  startRef: TokenReference,
  endRef: TokenReference,
): TokenReference[] {
  const [, startTone, startKey] = startRef.split(".");
  const [, endTone, endKey] = endRef.split(".");
  if (!startTone || startTone !== endTone || !startKey || !endKey)
    throw new Error("Interpolation endpoints must belong to the same tone");
  const keys = orderedLevelIds(source, startTone);
  const startIndex = keys.indexOf(startKey);
  const endIndex = keys.indexOf(endKey);
  if (startIndex === -1 || endIndex === -1)
    throw new Error("Interpolation endpoints are outside the active intensity profile");
  return backgroundRefs.map((_, index) => {
    const progress = backgroundRefs.length === 1 ? 0 : index / (backgroundRefs.length - 1);
    return `color.${startTone}.${keys[Math.round(startIndex + (endIndex - startIndex) * progress)]}` as TokenReference;
  });
}

function upsert<T>(items: T[], predicate: (item: T) => boolean, value: T): void {
  const index = items.findIndex(predicate);
  if (index === -1) items.push(structuredClone(value));
  else items[index] = structuredClone(value);
}

function defaultOnColor(backgroundRef: TokenReference, dark: boolean): OnColorContract {
  const toneId = backgroundRef.split(".")[1] ?? "main";
  const opposite = dark ? "soft" : "strong";
  return {
    backgroundRef,
    foreground: {
      primary: `color.neutral.${opposite}-2`,
      secondary: `color.neutral.${opposite}-1`,
      tertiary: `color.neutral.${opposite}-1`,
      muted: `color.neutral.${opposite}-1`,
      accent: `color.${dark ? "accent" : "main"}.${opposite}-1`,
    },
    border: {
      default: `color.${toneId}.${dark ? "soft-1" : "strong-1"}`,
      soft: `color.${toneId}.${dark ? "soft-2" : "base"}`,
      strong: `color.${toneId}.strong-2`,
    },
    borderSoftDecorative: true,
    provenance: "generated",
  };
}

function regenerateRamp(ramp: ColorRamp): void {
  const generated = generateColorRamp(ramp.baseColor, ramp.generator, ramp.stops);
  ramp.generator.basePosition = generated.basePosition;
  ramp.stops = generated.stops;
}

function initialPosition(index: number, count: number, dark: boolean): RampPosition {
  const normal = ["100", "300", "600", "800", "950"] as const;
  const reversed = ["950", "800", "600", "300", "100"] as const;
  const choices = dark ? reversed : normal;
  return choices[Math.round((index / Math.max(1, count - 1)) * (choices.length - 1))]!;
}

function initialIntensityPosition(
  profile: IntensityProfile,
  ramp: ColorRamp,
  theme: StyleflowProjectSource["themes"][number],
  levelId: string,
  fallbackOrder: number,
): RampPosition {
  const match = /^(soft|strong)-([1-9][0-9]*)$/.exec(levelId);
  if (!match)
    return initialPosition(fallbackOrder, profile.levels.length, theme.polarity === "dark");
  const side = match[1]!;
  const distance = Number(match[2]);
  const closerId = distance === 1 ? "base" : `${side}-${distance - 1}`;
  const closerPosition = profile.mappingByTheme[theme.id]?.[closerId];
  if (!closerPosition)
    return initialPosition(fallbackOrder, profile.levels.length, theme.polarity === "dark");
  const base = Number(profile.mappingByTheme[theme.id]?.base ?? ramp.generator.basePosition);
  const closer = Number(closerPosition);
  const defaultDirection =
    side === "soft" ? (theme.polarity === "dark" ? 1 : -1) : theme.polarity === "dark" ? -1 : 1;
  const direction = closer === base ? defaultDirection : Math.sign(closer - base);
  const next = [...ANCHOR_POSITIONS]
    .filter((position) => (Number(position) - closer) * direction > 0)
    .sort((left, right) => Math.abs(Number(left) - closer) - Math.abs(Number(right) - closer))[0];
  return (
    next ?? (direction < 0 ? ANCHOR_POSITIONS[0]! : ANCHOR_POSITIONS[ANCHOR_POSITIONS.length - 1]!)
  );
}

function defaultPositionAroundBase(
  ramp: ColorRamp,
  theme: StyleflowProjectSource["themes"][number],
  levelId: string,
): RampPosition {
  if (levelId === "base") return ramp.generator.basePosition;
  const match = /^(soft|strong)-([1-9][0-9]*)$/.exec(levelId);
  if (!match) return ramp.generator.basePosition;
  const dark = theme.polarity === "dark" || theme.parentId === "dark";
  const softDirection = dark ? 1 : -1;
  const direction = match[1] === "soft" ? softDirection : -softDirection;
  const distance = Number(match[2]);
  const base = Number(ramp.generator.basePosition);
  const candidates = [...ANCHOR_POSITIONS]
    .filter((position) => (Number(position) - base) * direction > 0)
    .sort((left, right) => Math.abs(Number(left) - base) - Math.abs(Number(right) - base));
  return (
    candidates[Math.min(distance - 1, Math.max(0, candidates.length - 1))] ??
    ramp.generator.basePosition
  );
}

function createToneDependencies(source: StyleflowProjectSource, ramp: ColorRamp): void {
  const levels = DEFAULT_INTENSITY_LEVELS.map((level) => ({ ...level }));
  source.colors.intensityProfiles.push({
    toneId: ramp.id,
    levels,
    mappingByTheme: Object.fromEntries(
      source.themes.map((theme) => [
        theme.id,
        Object.fromEntries(
          levels.map((level) => [level.id, defaultPositionAroundBase(ramp, theme, level.id)]),
        ),
      ]),
    ),
  });
  for (const [index, level] of levels.entries()) {
    const reference = `color.${ramp.id}.${level.id}` as TokenReference;
    source.colors.onColors.push(defaultOnColor(reference, index >= Math.ceil(levels.length / 2)));
    source.colors.surfaces.push({
      toneId: ramp.id,
      intensity: level.id,
      backgrounds: {
        default: reference,
        raised: `color.${ramp.id}.${levels[Math.max(0, index - 1)]!.id}`,
        sunken: `color.${ramp.id}.${levels[Math.min(levels.length - 1, index + 1)]!.id}`,
      },
    });
  }
}

function replaceToneRef(reference: TokenReference, from: string, to: string): TokenReference {
  return reference.startsWith(`color.${from}.`)
    ? (reference.replace(`color.${from}.`, `color.${to}.`) as TokenReference)
    : reference;
}

function remapRecipeReferences(recipe: InteractionStateRecipe, from: string, to: string): void {
  if (recipe.background.kind === "token")
    recipe.background.reference = replaceToneRef(recipe.background.reference, from, to);
  if (recipe.foregroundOverrideRef)
    recipe.foregroundOverrideRef = replaceToneRef(recipe.foregroundOverrideRef, from, to);
  if (recipe.border.kind === "role" && recipe.border.overrideRef)
    recipe.border.overrideRef = replaceToneRef(recipe.border.overrideRef, from, to);
  if (recipe.focusRing)
    recipe.focusRing.colorRef = replaceToneRef(recipe.focusRing.colorRef, from, to);
}

function remapToneReferences(source: StyleflowProjectSource, from: string, to: string): void {
  for (const theme of source.themes) {
    theme.canvasToken = replaceToneRef(theme.canvasToken, from, to);
    theme.tokenOverrides = Object.fromEntries(
      Object.entries(theme.tokenOverrides).map(([key, value]) => [
        key.startsWith(`color.${from}.`) ? key.replace(`color.${from}.`, `color.${to}.`) : key,
        value,
      ]),
    );
  }
  for (const contract of source.colors.onColors) {
    const ownedByDeletedTone = contract.backgroundRef.startsWith(`color.${from}.`);
    if (!ownedByDeletedTone)
      contract.backgroundRef = replaceToneRef(contract.backgroundRef, from, to);
    for (const role of FOREGROUND_ROLES)
      contract.foreground[role] = replaceToneRef(contract.foreground[role], from, to);
    for (const role of BORDER_ROLES)
      contract.border[role] = replaceToneRef(contract.border[role], from, to);
    for (const override of Object.values(contract.themeOverrides ?? {})) {
      for (const role of FOREGROUND_ROLES)
        if (override.foreground?.[role])
          override.foreground[role] = replaceToneRef(override.foreground[role]!, from, to);
      for (const role of BORDER_ROLES)
        if (override.border?.[role])
          override.border[role] = replaceToneRef(override.border[role]!, from, to);
    }
    if (contract.compositeOn) contract.compositeOn = replaceToneRef(contract.compositeOn, from, to);
  }
  for (const surface of source.colors.surfaces)
    for (const role of SURFACE_ROLES)
      surface.backgrounds[role] = replaceToneRef(surface.backgrounds[role], from, to);
  for (const interaction of source.colors.interactions.recipes)
    for (const state of INTERACTION_STATES)
      remapRecipeReferences(interaction.states[state], from, to);
  for (const mapping of source.colors.interactions.mappings)
    mapping.contextBackgroundRef = replaceToneRef(mapping.contextBackgroundRef, from, to);
}

function reconcileInteractionMappings(source: StyleflowProjectSource): void {
  const contexts = [
    ...new Set(source.colors.surfaces.flatMap((surface) => Object.values(surface.backgrounds))),
  ];
  const themeIds = new Set(source.themes.map((theme) => theme.id));
  const priorityIds = new Set(source.colors.interactions.priorities.map((priority) => priority.id));
  const recipeIds = new Set(source.colors.interactions.recipes.map((recipe) => recipe.id));
  if (recipeIds.size === 0) throw new Error("A project must keep at least one interaction recipe");
  const contextIds = new Set(contexts);
  source.colors.interactions.mappings = [
    ...new Map(
      source.colors.interactions.mappings
        .filter(
          (mapping) =>
            themeIds.has(mapping.themeId) &&
            priorityIds.has(mapping.priorityId) &&
            recipeIds.has(mapping.recipeId) &&
            contextIds.has(mapping.contextBackgroundRef),
        )
        .map((mapping) => [
          `${mapping.themeId}:${mapping.contextBackgroundRef}:${mapping.priorityId}`,
          mapping,
        ]),
    ).values(),
  ];
  const recipeOrder = new Map(
    [...source.colors.interactions.recipes]
      .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id, "en"))
      .map((recipe, index) => [recipe.id, index]),
  );
  for (const theme of source.themes)
    for (const priority of source.colors.interactions.priorities) {
      const counts = new Map<string, number>();
      for (const mapping of source.colors.interactions.mappings)
        if (mapping.themeId === theme.id && mapping.priorityId === priority.id)
          counts.set(mapping.recipeId, (counts.get(mapping.recipeId) ?? 0) + 1);
      const fallbackRecipeId = [...source.colors.interactions.recipes].sort((left, right) => {
        const count = (counts.get(right.id) ?? 0) - (counts.get(left.id) ?? 0);
        return count || (recipeOrder.get(left.id) ?? 0) - (recipeOrder.get(right.id) ?? 0);
      })[0]!.id;
      for (const contextBackgroundRef of contexts) {
        const exists = source.colors.interactions.mappings.some(
          (mapping) =>
            mapping.themeId === theme.id &&
            mapping.contextBackgroundRef === contextBackgroundRef &&
            mapping.priorityId === priority.id,
        );
        if (!exists)
          source.colors.interactions.mappings.push({
            themeId: theme.id,
            contextBackgroundRef,
            priorityId: priority.id,
            recipeId: fallbackRecipeId,
            provenance: "generated",
          });
      }
    }
}

/*
 * Rewrites a token reference only where a whole string value or object key
 * equals it, so `color.main.soft-1` never touches `color.main.soft-10`. When a
 * renamed key collides with an existing one, the existing value is kept: it
 * is the surviving token's own authored value.
 */
function remapExactReference(node: unknown, from: string, to: string): unknown {
  if (typeof node === "string") return node === from ? to : node;
  if (Array.isArray(node)) {
    for (let index = 0; index < node.length; index += 1)
      node[index] = remapExactReference(node[index], from, to);
    return node;
  }
  if (node && typeof node === "object") {
    const record = node as Record<string, unknown>;
    const keepExisting = Object.hasOwn(record, from) && Object.hasOwn(record, to);
    const entries = Object.entries(record)
      .filter(([key]) => !(keepExisting && key === from))
      .map(([key, value]) => [key === from ? to : key, remapExactReference(value, from, to)]);
    for (const key of Object.keys(record)) delete record[key];
    for (const [key, value] of entries) record[key as string] = value;
    return record;
  }
  return node;
}

function countExactReferences(node: unknown, reference: string): number {
  if (typeof node === "string") return node === reference ? 1 : 0;
  if (Array.isArray(node))
    return node.reduce<number>((total, item) => total + countExactReferences(item, reference), 0);
  if (node && typeof node === "object")
    return Object.entries(node).reduce<number>(
      (total, [key, value]) =>
        total + (key === reference ? 1 : 0) + countExactReferences(value, reference),
      0,
    );
  return 0;
}

/* References to an intensity outside the entities deleted together with it. */
function intensityExternalReferences(
  source: StyleflowProjectSource,
  toneId: string,
  levelId: string,
): number {
  const reference = `color.${toneId}.${levelId}`;
  const clone = structuredClone(source);
  clone.colors.onColors = clone.colors.onColors.filter((item) => item.backgroundRef !== reference);
  clone.colors.surfaces = clone.colors.surfaces.filter(
    (item) => !(item.toneId === toneId && item.intensity === levelId),
  );
  clone.colors.interactions.mappings = clone.colors.interactions.mappings.filter(
    (item) => item.contextBackgroundRef !== reference,
  );
  return countExactReferences(clone, reference);
}

/* Intensity IDs of a tone that stay referenced outside the tone itself. */
function toneExternalIntensities(source: StyleflowProjectSource, toneId: string): Set<string> {
  const clone = structuredClone(source);
  clone.colors.ramps = clone.colors.ramps.filter((item) => item.id !== toneId);
  clone.colors.intensityProfiles = clone.colors.intensityProfiles.filter(
    (item) => item.toneId !== toneId,
  );
  clone.colors.onColors = clone.colors.onColors.filter(
    (item) => !item.backgroundRef.startsWith(`color.${toneId}.`),
  );
  clone.colors.surfaces = clone.colors.surfaces.filter((item) => item.toneId !== toneId);
  clone.colors.interactions.mappings = clone.colors.interactions.mappings.filter(
    (item) => !item.contextBackgroundRef.startsWith(`color.${toneId}.`),
  );
  const prefix = `color.${toneId}.`;
  const found = new Set<string>();
  const visit = (node: unknown): void => {
    if (typeof node === "string") {
      if (node.startsWith(prefix)) found.add(node.slice(prefix.length));
    } else if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === "object")
      for (const [key, value] of Object.entries(node)) {
        if (key.startsWith(prefix)) found.add(key.slice(prefix.length));
        visit(value);
      }
  };
  visit(clone);
  return found;
}

function themeDescendants(source: StyleflowProjectSource, themeId: string): Set<string> {
  const descendants = new Set<string>();
  let frontier = [themeId];
  while (frontier.length) {
    const children = source.themes
      .filter((theme) => theme.parentId && frontier.includes(theme.parentId))
      .map((theme) => theme.id)
      .filter((id) => !descendants.has(id) && id !== themeId);
    children.forEach((id) => descendants.add(id));
    frontier = children;
  }
  return descendants;
}

/* A token reference a theme override may target: an existing intensity or ramp stop position. */
function isResolvableColorReference(source: StyleflowProjectSource, reference: string): boolean {
  const [kind, toneId, key, ...rest] = reference.split(".");
  if (kind !== "color" || !toneId || !key || rest.length) return false;
  if (!source.colors.ramps.some((ramp) => ramp.id === toneId)) return false;
  if (/^\d{3,4}$/.test(key)) return true;
  return Boolean(
    source.colors.intensityProfiles
      .find((profile) => profile.toneId === toneId)
      ?.levels.some((level) => level.id === key),
  );
}

function assertReplacement(
  kind: string,
  deletedId: string,
  replacementId: string | undefined,
  candidates: Iterable<string>,
): void {
  if (replacementId === undefined) return;
  if (replacementId === deletedId)
    throw new Error(`Choose a replacement ${kind} other than "${deletedId}"`);
  if (![...candidates].includes(replacementId))
    throw new Error(`Unknown replacement ${kind} "${replacementId}"`);
}

function toneHasExternalReferences(source: StyleflowProjectSource, toneId: string): boolean {
  const clone = structuredClone(source);
  clone.colors.ramps = clone.colors.ramps.filter((item) => item.id !== toneId);
  clone.colors.intensityProfiles = clone.colors.intensityProfiles.filter(
    (item) => item.toneId !== toneId,
  );
  clone.colors.onColors = clone.colors.onColors.filter(
    (item) => !item.backgroundRef.startsWith(`color.${toneId}.`),
  );
  clone.colors.surfaces = clone.colors.surfaces.filter((item) => item.toneId !== toneId);
  clone.colors.interactions.mappings = clone.colors.interactions.mappings.filter(
    (item) => !item.contextBackgroundRef.startsWith(`color.${toneId}.`),
  );
  return JSON.stringify(clone).includes(`color.${toneId}.`);
}

function resetOnColors(
  source: StyleflowProjectSource,
  themeId: string,
  backgroundRefs: TokenReference[],
): void {
  assertThemeExists(source, themeId);
  for (const contract of source.colors.onColors) {
    if (!backgroundRefs.includes(contract.backgroundRef)) continue;
    if (contract.themeOverrides) delete contract.themeOverrides[themeId];
    if (contract.themeOverrides && Object.keys(contract.themeOverrides).length === 0)
      delete contract.themeOverrides;
  }
}

function recipeFor(
  source: StyleflowProjectSource,
  role: LayoutRecipe["role"],
  density: LayoutRecipe["density"],
): LayoutRecipe {
  const recipe = source.layout.recipes.find(
    (item) => item.role === role && item.density === density,
  );
  if (!recipe) throw new Error(`Unknown layout recipe "${role}:${density}"`);
  return recipe;
}

function remapTypographyRecipe(
  recipe: TypographyRecipe,
  key: "tyId" | "variantId" | "weightId",
  from: string,
  to: string,
): void {
  if (recipe[key] === from) recipe[key] = to;
}

function typographyRecipeKey(recipe: TypographyRecipe): string {
  return `${recipe.tyId}:${recipe.variantId}:${recipe.weightId}`;
}

function dedupeTypographyRecipes(source: StyleflowProjectSource): void {
  const recipes = new Map<string, TypographyRecipe>();
  for (const recipe of source.typography.recipes) {
    const key = typographyRecipeKey(recipe);
    const current = recipes.get(key);
    if (!current || (current.provenance !== "manual" && recipe.provenance === "manual"))
      recipes.set(key, recipe);
  }
  source.typography.recipes = [...recipes.values()];
}

function createTypographyRecipe(
  source: StyleflowProjectSource,
  tyId: string,
  variantId: string,
  weightId: string,
): TypographyRecipe {
  const template =
    source.typography.recipes.find((item) => item.tyId === tyId && item.weightId === weightId) ??
    source.typography.recipes.find((item) => item.weightId === weightId) ??
    source.typography.recipes[0];
  if (template)
    return { ...structuredClone(template), tyId, variantId, weightId, provenance: "generated" };
  const breakpoints = [...source.layout.scales.breakpoints].sort(
    (left, right) => left.order - right.order,
  );
  return {
    tyId,
    variantId,
    weightId,
    provenance: "generated",
    valuesByBreakpoint: Object.fromEntries(
      breakpoints.map((breakpoint, index) => [
        breakpoint.id,
        index === 0
          ? {
              fontSize: { value: "1rem" },
              lineHeight: { value: "1.5" },
              letterSpacing: { value: "0em" },
              textCase: { value: "original" },
              fontVariationSettings: {},
            }
          : {
              fontSize: { inherit: true },
              lineHeight: { inherit: true },
              letterSpacing: { inherit: true },
              textCase: { inherit: true },
              fontVariationSettings: {},
            },
      ]),
    ),
  };
}

export function affectedPaths(operation: DraftOperation): string[] {
  switch (operation.type) {
    case "replace-source":
      return ["/"];
    case "set-project-metadata":
      return ["/project/name", "/project/description"];
    case "set-accessibility":
      return ["/settings/accessibility"];
    case "set-figma-font-mapping":
      return [`/settings/targets/figmaFontMappings/${operation.fontSlotId}`];
    case "set-authoring-status":
      return ["/settings/authoring/setupStatus"];
    case "create-color-ramp":
      return [
        `/colors/ramps/${operation.ramp.id}`,
        `/colors/intensityProfiles/${operation.ramp.id}`,
        `/colors/onColors/${operation.ramp.id}`,
        `/colors/surfaces/${operation.ramp.id}`,
      ];
    case "update-color-ramp":
      return Object.keys(operation.patch)
        .map((key) => `/colors/ramps/${operation.toneId}/${key}`)
        .concat(
          operation.regenerate
            ? [
                `/colors/ramps/${operation.toneId}/stops`,
                `/colors/intensityProfiles/${operation.toneId}`,
              ]
            : [],
        );
    case "delete-color-ramp":
      return [
        `/colors/ramps/${operation.toneId}`,
        `/colors/intensityProfiles/${operation.toneId}`,
        `/colors/onColors/${operation.toneId}`,
        `/colors/surfaces/${operation.toneId}`,
      ];
    case "set-ramp-stop":
      return [`/colors/ramps/${operation.toneId}/stops/${operation.stop.position}`];
    case "reset-ramp-stop":
      return [`/colors/ramps/${operation.toneId}/stops/${operation.position}`];
    case "upsert-intensity-level":
      return [`/colors/intensityProfiles/${operation.toneId}/levels/${operation.level.id}`];
    case "delete-intensity-level":
      return [`/colors/intensityProfiles/${operation.toneId}/levels/${operation.levelId}`];
    case "set-intensity-mapping":
      return [
        `/colors/intensityProfiles/${operation.toneId}/mappingByTheme/${operation.themeId}/${operation.levelId}`,
      ];
    case "upsert-theme":
      return [`/themes/${operation.theme.id}`];
    case "delete-theme":
      return [`/themes/${operation.themeId}`];
    case "set-on-color":
    case "auto-solve-on-color":
    case "relative-on-color":
    case "interpolate-on-color":
      return operation.backgroundRefs.map(
        (reference) =>
          `/colors/onColors/${reference}/themeOverrides/${operation.themeId}/${operation.target.group}/${operation.target.role}`,
      );
    case "copy-on-color-roles":
    case "reset-on-color":
      return operation.backgroundRefs.map(
        (reference) => `/colors/onColors/${reference}/themeOverrides/${operation.themeId}`,
      );
    case "set-theme-override":
      return [`/themes/${operation.themeId}/tokenOverrides/${operation.tokenRef}`];
    case "set-surface-recipe":
      return [`/colors/surfaces/${operation.recipe.toneId}:${operation.recipe.intensity}`];
    case "upsert-interaction-priority":
      return [`/colors/interactions/priorities/${operation.priority.id}`];
    case "delete-interaction-priority":
      return [`/colors/interactions/priorities/${operation.priorityId}`];
    case "upsert-interaction-recipe":
      return [`/colors/interactions/recipes/${operation.recipe.id}`];
    case "delete-interaction-recipe":
      return [`/colors/interactions/recipes/${operation.recipeId}`];
    case "set-interaction-mappings":
      return operation.mappings.map(
        (mapping) =>
          `/colors/interactions/mappings/${mapping.themeId}:${mapping.contextBackgroundRef}:${mapping.priorityId}`,
      );
    case "upsert-layout-scale-entry":
      return [`/layout/scales/${operation.scale}/${operation.entry.id}`];
    case "delete-layout-scale-entry":
      return [`/layout/scales/${operation.scale}/${operation.entryId}`];
    case "upsert-breakpoint":
      return [`/layout/scales/breakpoints/${operation.breakpoint.id}`];
    case "delete-breakpoint":
      return [`/layout/scales/breakpoints/${operation.breakpointId}`];
    case "set-layout-cell":
      return [
        `/layout/recipes/${operation.edit.role}:${operation.edit.density}/${operation.edit.breakpointId}/${operation.edit.property}`,
      ];
    case "bulk-set-layout-cells":
      return operation.edits.map(
        (edit) =>
          `/layout/recipes/${edit.role}:${edit.density}/${edit.breakpointId}/${edit.property}`,
      );
    case "upsert-font-slot":
      return [`/typography/fontSlots/${operation.fontSlot.id}`];
    case "delete-font-slot":
      return [`/typography/fontSlots/${operation.fontSlotId}`];
    case "upsert-typography-type":
      return [
        `/typography/types/${operation.typographyType.id}`,
        `/typography/generator/byType/${operation.typographyType.id}`,
      ];
    case "delete-typography-type":
      return [
        `/typography/types/${operation.typeId}`,
        `/typography/generator/byType/${operation.typeId}`,
      ];
    case "upsert-typography-variant":
      return [`/typography/types/${operation.typeId}/variants/${operation.variant.id}`];
    case "delete-typography-variant":
      return [`/typography/types/${operation.typeId}/variants/${operation.variantId}`];
    case "upsert-typography-weight":
      return [`/typography/weights/${operation.weight.id}`];
    case "delete-typography-weight":
      return [`/typography/weights/${operation.weightId}`];
    case "set-typography-generator":
      return ["/typography/generator", "/typography/recipes/generated"];
    case "set-typography-recipe":
      return [
        `/typography/recipes/${operation.recipe.tyId}:${operation.recipe.variantId}:${operation.recipe.weightId}`,
      ];
    case "set-typography-tag-mappings":
      return ["/typography/tagMappings"];
    case "set-agent-policy":
      return ["/agentPolicy"];
  }
}

export function applyDraftOperations(
  source: StyleflowProjectSource,
  operations: DraftOperation[],
): StyleflowProjectSource {
  const next = structuredClone(source);
  for (const operation of operations) {
    switch (operation.type) {
      case "replace-source":
        Object.assign(next, structuredClone(operation.source));
        break;
      case "set-project-metadata":
        next.project.name = operation.name;
        if (operation.description === undefined) delete next.project.description;
        else next.project.description = operation.description;
        break;
      case "set-accessibility":
        next.settings.accessibility = { level: operation.level, policy: operation.policy };
        break;
      case "set-figma-font-mapping": {
        if (!next.typography.fontSlots.some((item) => item.id === operation.fontSlotId))
          throw new Error(`Unknown font slot "${operation.fontSlotId}"`);
        next.settings.targets.figmaFontMappings ??= {};
        if (operation.mapping === null) {
          delete next.settings.targets.figmaFontMappings[operation.fontSlotId];
          if (Object.keys(next.settings.targets.figmaFontMappings).length === 0)
            delete next.settings.targets.figmaFontMappings;
          break;
        }
        next.settings.targets.figmaFontMappings[operation.fontSlotId] = {
          family: operation.mapping.family.trim(),
          stylesByWeight: Object.fromEntries(
            Object.entries(operation.mapping.stylesByWeight).map(([weightId, style]) => [
              weightId,
              style.trim(),
            ]),
          ),
        };
        break;
      }
      case "set-authoring-status":
        next.settings.authoring.setupStatus = operation.status;
        break;
      case "create-color-ramp": {
        if (next.colors.ramps.some((item) => item.id === operation.ramp.id))
          throw new Error(`Tone "${operation.ramp.id}" already exists`);
        const ramp = structuredClone(operation.ramp);
        regenerateRamp(ramp);
        next.colors.ramps.push(ramp);
        createToneDependencies(next, ramp);
        break;
      }
      case "update-color-ramp": {
        const ramp = next.colors.ramps.find((item) => item.id === operation.toneId);
        if (!ramp) throw new Error(`Unknown tone "${operation.toneId}"`);
        const previousBasePosition = ramp.generator.basePosition;
        Object.assign(ramp, structuredClone(operation.patch));
        if (operation.regenerate) {
          regenerateRamp(ramp);
          const profile = next.colors.intensityProfiles.find(
            (item) => item.toneId === operation.toneId,
          );
          if (profile)
            for (const mapping of Object.values(profile.mappingByTheme))
              if (mapping.base === previousBasePosition) mapping.base = ramp.generator.basePosition;
        }
        break;
      }
      case "delete-color-ramp": {
        if (operation.toneId === "main") throw new Error("The core main tone cannot be deleted");
        if (next.colors.ramps.length === 1)
          throw new Error("A project must keep at least one color tone");
        if (operation.replacementToneId) {
          if (
            operation.replacementToneId === operation.toneId ||
            !next.colors.ramps.some((item) => item.id === operation.replacementToneId)
          )
            throw new Error("A valid replacement tone is required");
          const replacementLevels = new Set(
            next.colors.intensityProfiles
              .find((item) => item.toneId === operation.replacementToneId)
              ?.levels.map((level) => level.id) ?? [],
          );
          const missing = [...toneExternalIntensities(next, operation.toneId)].filter(
            (level) => !/^\d{3,4}$/.test(level) && !replacementLevels.has(level),
          );
          if (missing.length)
            throw new Error(
              `Replacement tone "${operation.replacementToneId}" has no ${missing
                .map((level) => `"${level}"`)
                .join(", ")} intensity used by references to "${operation.toneId}"`,
            );
          remapToneReferences(next, operation.toneId, operation.replacementToneId);
        } else if (toneHasExternalReferences(next, operation.toneId)) {
          throw new Error(`Tone "${operation.toneId}" is referenced; use Replace & delete`);
        }
        next.colors.ramps = next.colors.ramps.filter((item) => item.id !== operation.toneId);
        next.colors.intensityProfiles = next.colors.intensityProfiles.filter(
          (item) => item.toneId !== operation.toneId,
        );
        next.colors.onColors = next.colors.onColors.filter(
          (item) => !item.backgroundRef.startsWith(`color.${operation.toneId}.`),
        );
        next.colors.surfaces = next.colors.surfaces.filter(
          (item) => item.toneId !== operation.toneId,
        );
        break;
      }
      case "set-ramp-stop": {
        const ramp = next.colors.ramps.find((item) => item.id === operation.toneId);
        if (!ramp) throw new Error(`Unknown tone "${operation.toneId}"`);
        if (operation.stop.position === ramp.generator.basePosition)
          throw new Error("Edit the ramp Base color instead of overriding its anchor");
        upsert(ramp.stops, (stop) => stop.position === operation.stop.position, {
          ...operation.stop,
          value: renderOklchSource(operation.stop.source).value,
          overridden: true,
        });
        break;
      }
      case "reset-ramp-stop": {
        const ramp = next.colors.ramps.find((item) => item.id === operation.toneId);
        if (!ramp) throw new Error(`Unknown tone "${operation.toneId}"`);
        if (operation.position === ramp.generator.basePosition)
          throw new Error("The authored Base color is already generated from its source");
        const stop = ramp.stops.find((item) => item.position === operation.position);
        if (!stop) throw new Error(`Unknown ramp stop "${operation.position}"`);
        if (!ANCHOR_POSITIONS.includes(operation.position as never)) {
          ramp.stops = ramp.stops.filter((item) => item.position !== operation.position);
          break;
        }
        stop.overridden = false;
        stop.generated = true;
        regenerateRamp(ramp);
        break;
      }
      case "upsert-intensity-level": {
        const profile = next.colors.intensityProfiles.find(
          (item) => item.toneId === operation.toneId,
        );
        if (!profile) throw new Error(`Unknown intensity profile "${operation.toneId}"`);
        if (!/^(base|soft-[1-9][0-9]*|strong-[1-9][0-9]*)$/.test(operation.level.id))
          throw new Error("Intensity IDs must be base, soft-N or strong-N");
        const canonicalLabel =
          operation.level.id === "base"
            ? "Base"
            : `${operation.level.id.startsWith("soft-") ? "Soft" : "Strong"} ${operation.level.id.split("-")[1]}`;
        if (operation.level.label !== canonicalLabel)
          throw new Error(`Intensity "${operation.level.id}" must use label "${canonicalLabel}"`);
        const existing = profile.levels.some((item) => item.id === operation.level.id);
        upsert(profile.levels, (item) => item.id === operation.level.id, operation.level);
        if (!existing) {
          const ramp = next.colors.ramps.find((item) => item.id === operation.toneId);
          if (!ramp) throw new Error(`Unknown tone "${operation.toneId}"`);
          for (const theme of next.themes)
            profile.mappingByTheme[theme.id]![operation.level.id] = initialIntensityPosition(
              profile,
              ramp,
              theme,
              operation.level.id,
              operation.level.order,
            );
          const ref = `color.${operation.toneId}.${operation.level.id}` as TokenReference;
          next.colors.onColors.push(
            defaultOnColor(ref, operation.level.order >= profile.levels.length / 2),
          );
          next.colors.surfaces.push({
            toneId: operation.toneId,
            intensity: operation.level.id,
            backgrounds: { default: ref, raised: ref, sunken: ref },
          });
        }
        break;
      }
      case "delete-intensity-level": {
        let profile = next.colors.intensityProfiles.find(
          (item) => item.toneId === operation.toneId,
        );
        if (!profile) throw new Error(`Unknown intensity profile "${operation.toneId}"`);
        if (operation.levelId === "base") throw new Error("Base is the required core intensity");
        if (profile.levels.length === 1)
          throw new Error("An intensity profile must keep at least one level");
        if (!profile.levels.some((item) => item.id === operation.levelId))
          throw new Error(`Unknown intensity "${operation.levelId}"`);
        const [side, step] = operation.levelId.split("-");
        const outer = `${side}-${Number(step) + 1}`;
        if (profile.levels.some((item) => item.id === outer))
          throw new Error(
            `Only the outermost ${side} intensity can be deleted; delete "${outer}" first`,
          );
        assertReplacement(
          "intensity",
          operation.levelId,
          operation.replacementLevelId,
          profile.levels.map((item) => item.id),
        );
        const ref = `color.${operation.toneId}.${operation.levelId}` as TokenReference;
        const replacement = operation.replacementLevelId
          ? (`color.${operation.toneId}.${operation.replacementLevelId}` as TokenReference)
          : undefined;
        const external = intensityExternalReferences(next, operation.toneId, operation.levelId) > 0;
        if (external && !replacement)
          throw new Error(`Intensity "${operation.levelId}" is referenced; use Replace & delete`);
        next.colors.onColors = next.colors.onColors.filter((item) => item.backgroundRef !== ref);
        next.colors.surfaces = next.colors.surfaces.filter(
          (item) => !(item.toneId === operation.toneId && item.intensity === operation.levelId),
        );
        if (replacement) {
          remapExactReference(next, ref, replacement);
          profile = next.colors.intensityProfiles.find((item) => item.toneId === operation.toneId);
          if (!profile) throw new Error(`Unknown intensity profile "${operation.toneId}"`);
        }
        profile.levels = profile.levels.filter((item) => item.id !== operation.levelId);
        for (const mapping of Object.values(profile.mappingByTheme))
          delete mapping[operation.levelId];
        break;
      }
      case "set-intensity-mapping": {
        const profile = next.colors.intensityProfiles.find(
          (item) => item.toneId === operation.toneId,
        );
        if (!profile?.levels.some((item) => item.id === operation.levelId))
          throw new Error("Unknown intensity coordinate");
        if (!next.themes.some((item) => item.id === operation.themeId))
          throw new Error(`Unknown theme "${operation.themeId}"`);
        profile.mappingByTheme[operation.themeId] ??= {};
        profile.mappingByTheme[operation.themeId]![operation.levelId] = operation.position;
        break;
      }
      case "upsert-theme": {
        const exists = next.themes.some((theme) => theme.id === operation.theme.id);
        const mappingSourceThemeId = operation.theme.parentId ?? next.themes[0]?.id;
        upsert(next.themes, (theme) => theme.id === operation.theme.id, operation.theme);
        if (!exists) {
          for (const profile of next.colors.intensityProfiles) {
            const sourceMapping = operation.theme.parentId
              ? profile.mappingByTheme[operation.theme.parentId]
              : Object.values(profile.mappingByTheme)[0];
            profile.mappingByTheme[operation.theme.id] = structuredClone(sourceMapping ?? {});
          }
          if (mappingSourceThemeId)
            next.colors.interactions.mappings.push(
              ...next.colors.interactions.mappings
                .filter((mapping) => mapping.themeId === mappingSourceThemeId)
                .map((mapping) => ({
                  ...structuredClone(mapping),
                  themeId: operation.theme.id,
                  provenance: "generated" as const,
                })),
            );
        }
        break;
      }
      case "delete-theme":
        if (next.themes.length === 1) throw new Error("A project must keep at least one theme");
        if (operation.reparentChildrenTo !== undefined) {
          assertReplacement(
            "parent theme",
            operation.themeId,
            operation.reparentChildrenTo,
            next.themes.map((theme) => theme.id),
          );
          if (themeDescendants(next, operation.themeId).has(operation.reparentChildrenTo))
            throw new Error(
              `Theme "${operation.reparentChildrenTo}" descends from "${operation.themeId}" and cannot become its children's parent`,
            );
        }
        next.themes = next.themes.filter((theme) => theme.id !== operation.themeId);
        for (const theme of next.themes)
          if (theme.parentId === operation.themeId) {
            if (operation.reparentChildrenTo) theme.parentId = operation.reparentChildrenTo;
            else delete theme.parentId;
          }
        for (const profile of next.colors.intensityProfiles)
          delete profile.mappingByTheme[operation.themeId];
        for (const contract of next.colors.onColors) {
          if (contract.themeOverrides) delete contract.themeOverrides[operation.themeId];
          if (contract.themeOverrides && Object.keys(contract.themeOverrides).length === 0)
            delete contract.themeOverrides;
        }
        next.colors.interactions.mappings = next.colors.interactions.mappings.filter(
          (item) => item.themeId !== operation.themeId,
        );
        break;
      case "set-on-color":
        assertThemeExists(next, operation.themeId);
        for (const contract of next.colors.onColors)
          if (operation.backgroundRefs.includes(contract.backgroundRef)) {
            setRole(
              contract,
              operation.target,
              operation.tokenRef,
              operation.themeId,
              operation.provenance,
            );
          }
        break;
      case "auto-solve-on-color":
        assertThemeExists(next, operation.themeId);
        for (const contract of next.colors.onColors)
          if (operation.backgroundRefs.includes(contract.backgroundRef)) {
            const candidate = chooseBestCandidate(
              next,
              operation.themeId,
              contract.backgroundRef,
              operation.target,
            );
            if (candidate) {
              setRole(contract, operation.target, candidate, operation.themeId, "bulk");
            }
          }
        break;
      case "relative-on-color":
        assertThemeExists(next, operation.themeId);
        for (const contract of next.colors.onColors)
          if (operation.backgroundRefs.includes(contract.backgroundRef)) {
            const candidate = relativeReference(
              next,
              contract.backgroundRef,
              operation.offset,
              operation.toneId,
            );
            if (candidate) {
              setRole(contract, operation.target, candidate, operation.themeId, "bulk");
            }
          }
        break;
      case "interpolate-on-color": {
        assertThemeExists(next, operation.themeId);
        const references = interpolateReferences(
          next,
          operation.backgroundRefs,
          operation.startRef,
          operation.endRef,
        );
        operation.backgroundRefs.forEach((backgroundRef, index) => {
          const contract = next.colors.onColors.find(
            (item) => item.backgroundRef === backgroundRef,
          );
          if (contract && references[index]) {
            setRole(contract, operation.target, references[index]!, operation.themeId, "bulk");
          }
        });
        break;
      }
      case "copy-on-color-roles": {
        assertThemeExists(next, operation.themeId);
        const sourceContract = next.colors.onColors.find(
          (item) => item.backgroundRef === operation.sourceBackgroundRef,
        );
        if (!sourceContract)
          throw new Error(`Unknown on-color source "${operation.sourceBackgroundRef}"`);
        const sourceRoles = onColorRolesForTheme(sourceContract, operation.themeId);
        for (const contract of next.colors.onColors)
          if (operation.backgroundRefs.includes(contract.backgroundRef)) {
            if (operation.groups.includes("foreground"))
              for (const role of FOREGROUND_ROLES)
                setRole(
                  contract,
                  { group: "foreground", role },
                  sourceRoles.foreground[role],
                  operation.themeId,
                  "bulk",
                );
            if (operation.groups.includes("border"))
              for (const role of BORDER_ROLES)
                setRole(
                  contract,
                  { group: "border", role },
                  sourceRoles.border[role],
                  operation.themeId,
                  "bulk",
                );
          }
        break;
      }
      case "reset-on-color":
        resetOnColors(next, operation.themeId, operation.backgroundRefs);
        break;
      case "set-theme-override": {
        const theme = next.themes.find((item) => item.id === operation.themeId);
        if (!theme) throw new Error(`Unknown theme "${operation.themeId}"`);
        if (operation.value !== null && !isResolvableColorReference(next, operation.tokenRef))
          throw new Error(`Token "${operation.tokenRef}" does not exist and cannot be overridden`);
        if (operation.value === null) delete theme.tokenOverrides[operation.tokenRef];
        else theme.tokenOverrides[operation.tokenRef] = operation.value;
        break;
      }
      case "set-surface-recipe":
        upsert(
          next.colors.surfaces,
          (item) =>
            item.toneId === operation.recipe.toneId &&
            item.intensity === operation.recipe.intensity,
          operation.recipe,
        );
        break;
      case "upsert-interaction-priority":
        upsert(
          next.colors.interactions.priorities,
          (item) => item.id === operation.priority.id,
          operation.priority,
        );
        break;
      case "delete-interaction-priority": {
        if (next.colors.interactions.priorities.length === 1)
          throw new Error("A project must keep at least one interaction priority");
        next.colors.interactions.priorities = next.colors.interactions.priorities.filter(
          (item) => item.id !== operation.priorityId,
        );
        next.colors.interactions.mappings = next.colors.interactions.mappings.filter(
          (item) => item.priorityId !== operation.priorityId,
        );
        break;
      }
      case "upsert-interaction-recipe":
        upsert(
          next.colors.interactions.recipes,
          (item) => item.id === operation.recipe.id,
          operation.recipe,
        );
        break;
      case "delete-interaction-recipe": {
        if (next.colors.interactions.recipes.length === 1)
          throw new Error("A project must keep at least one interaction recipe");
        const referenced = next.colors.interactions.mappings.some(
          (item) => item.recipeId === operation.recipeId,
        );
        if (referenced && !operation.replacementRecipeId)
          throw new Error(`Recipe "${operation.recipeId}" is referenced; use Replace & delete`);
        assertReplacement(
          "recipe",
          operation.recipeId,
          operation.replacementRecipeId,
          next.colors.interactions.recipes.map((item) => item.id),
        );
        if (
          operation.replacementRecipeId &&
          !next.colors.interactions.recipes.some(
            (item) => item.id === operation.replacementRecipeId,
          )
        )
          throw new Error(`Unknown replacement recipe "${operation.replacementRecipeId}"`);
        if (operation.replacementRecipeId)
          for (const mapping of next.colors.interactions.mappings)
            if (mapping.recipeId === operation.recipeId) {
              mapping.recipeId = operation.replacementRecipeId;
              mapping.provenance = "manual";
            }
        next.colors.interactions.recipes = next.colors.interactions.recipes.filter(
          (item) => item.id !== operation.recipeId,
        );
        break;
      }
      case "set-interaction-mappings":
        for (const mapping of operation.mappings)
          upsert(
            next.colors.interactions.mappings,
            (item) =>
              item.themeId === mapping.themeId &&
              item.contextBackgroundRef === mapping.contextBackgroundRef &&
              item.priorityId === mapping.priorityId,
            mapping,
          );
        break;
      case "upsert-layout-scale-entry":
        upsert(
          next.layout.scales[operation.scale],
          (item) => item.id === operation.entry.id,
          operation.entry,
        );
        break;
      case "delete-layout-scale-entry": {
        const entries = next.layout.scales[operation.scale];
        if (entries.length === 1)
          throw new Error(`Scale "${operation.scale}" must keep at least one entry`);
        const affectedProperties = Object.entries(PROPERTY_SCALE)
          .filter(([, scale]) => scale === operation.scale)
          .map(([property]) => property as LayoutProperty);
        const referenced = next.layout.recipes.some((recipe) =>
          Object.values(recipe.valuesByBreakpoint).some((values) =>
            affectedProperties.some(
              (property) =>
                "scaleEntryId" in values[property] &&
                values[property].scaleEntryId === operation.entryId,
            ),
          ),
        );
        if (referenced && !operation.replacementEntryId)
          throw new Error(`Scale entry "${operation.entryId}" is referenced; use Replace & delete`);
        assertReplacement(
          "scale entry",
          operation.entryId,
          operation.replacementEntryId,
          entries.map((item) => item.id),
        );
        if (operation.replacementEntryId)
          for (const recipe of next.layout.recipes)
            for (const values of Object.values(recipe.valuesByBreakpoint))
              for (const property of affectedProperties)
                if (
                  "scaleEntryId" in values[property] &&
                  values[property].scaleEntryId === operation.entryId
                )
                  values[property] = { scaleEntryId: operation.replacementEntryId };
        next.layout.scales[operation.scale] = entries.filter(
          (item) => item.id !== operation.entryId,
        );
        break;
      }
      case "upsert-breakpoint": {
        const exists = next.layout.scales.breakpoints.some(
          (item) => item.id === operation.breakpoint.id,
        );
        upsert(
          next.layout.scales.breakpoints,
          (item) => item.id === operation.breakpoint.id,
          operation.breakpoint,
        );
        if (!exists) {
          for (const recipe of next.layout.recipes)
            recipe.valuesByBreakpoint[operation.breakpoint.id] = {
              gap: { inherit: true },
              paddingInline: { inherit: true },
              paddingBlock: { inherit: true },
              radius: { inherit: true },
              borderWidth: { inherit: true },
              containerMaxWidth: { inherit: true },
            };
          for (const recipe of next.typography.recipes)
            recipe.valuesByBreakpoint[operation.breakpoint.id] = {
              fontSize: { inherit: true },
              lineHeight: { inherit: true },
              letterSpacing: { inherit: true },
              textCase: { inherit: true },
              fontVariationSettings: {},
            };
        }
        break;
      }
      case "delete-breakpoint": {
        if (next.layout.scales.breakpoints.length === 1)
          throw new Error("A project must keep at least one breakpoint");
        const breakpoint = next.layout.scales.breakpoints.find(
          (item) => item.id === operation.breakpointId,
        );
        if (breakpoint?.minWidth === 0)
          throw new Error("The base 0px breakpoint cannot be deleted");
        next.layout.scales.breakpoints = next.layout.scales.breakpoints.filter(
          (item) => item.id !== operation.breakpointId,
        );
        for (const recipe of next.layout.recipes)
          delete recipe.valuesByBreakpoint[operation.breakpointId];
        for (const recipe of next.typography.recipes)
          delete recipe.valuesByBreakpoint[operation.breakpointId];
        break;
      }
      case "set-layout-cell":
        recipeFor(next, operation.edit.role, operation.edit.density).valuesByBreakpoint[
          operation.edit.breakpointId
        ]![operation.edit.property] = structuredClone(operation.edit.value);
        break;
      case "bulk-set-layout-cells":
        for (const edit of operation.edits)
          recipeFor(next, edit.role, edit.density).valuesByBreakpoint[edit.breakpointId]![
            edit.property
          ] = structuredClone(edit.value);
        break;
      case "upsert-font-slot": {
        const exists = next.typography.fontSlots.some((item) => item.id === operation.fontSlot.id);
        upsert(
          next.typography.fontSlots,
          (item) => item.id === operation.fontSlot.id,
          operation.fontSlot,
        );
        if (!exists)
          for (const weight of next.typography.weights) {
            weight.stylesByFontSlot[operation.fontSlot.id] = structuredClone(
              Object.values(weight.stylesByFontSlot)[0] ?? { fontWeight: 500, fontStyle: "normal" },
            );
          }
        break;
      }
      case "delete-font-slot": {
        if (next.typography.fontSlots.length === 1)
          throw new Error("Typography must keep at least one font slot");
        const referenced = next.typography.types.some(
          (item) => item.fontSlotId === operation.fontSlotId,
        );
        if (referenced && !operation.replacementFontSlotId)
          throw new Error(
            `Font slot "${operation.fontSlotId}" is referenced; use Replace & delete`,
          );
        assertReplacement(
          "font slot",
          operation.fontSlotId,
          operation.replacementFontSlotId,
          next.typography.fontSlots.map((item) => item.id),
        );
        if (operation.replacementFontSlotId)
          for (const item of next.typography.types)
            if (item.fontSlotId === operation.fontSlotId)
              item.fontSlotId = operation.replacementFontSlotId;
        next.typography.fontSlots = next.typography.fontSlots.filter(
          (item) => item.id !== operation.fontSlotId,
        );
        for (const weight of next.typography.weights)
          delete weight.stylesByFontSlot[operation.fontSlotId];
        if (next.settings.targets.figmaFontMappings) {
          delete next.settings.targets.figmaFontMappings[operation.fontSlotId];
          if (Object.keys(next.settings.targets.figmaFontMappings).length === 0)
            delete next.settings.targets.figmaFontMappings;
        }
        break;
      }
      case "upsert-typography-type": {
        const exists = next.typography.types.some(
          (item) => item.id === operation.typographyType.id,
        );
        upsert(
          next.typography.types,
          (item) => item.id === operation.typographyType.id,
          operation.typographyType,
        );
        if (!exists) {
          for (const variant of operation.typographyType.variants)
            for (const weight of next.typography.weights.filter((item) =>
              operation.typographyType.enabledWeightIds.includes(item.id),
            )) {
              next.typography.recipes.push(
                createTypographyRecipe(next, operation.typographyType.id, variant.id, weight.id),
              );
            }
        }
        if (!next.typography.generator.byType[operation.typographyType.id])
          next.typography.generator = completeTypographyGeneratorSettings(next);
        break;
      }
      case "delete-typography-type": {
        if (next.typography.types.length === 1)
          throw new Error("Typography must keep at least one type");
        const referenced =
          next.typography.recipes.some((item) => item.tyId === operation.typeId) ||
          next.typography.tagMappings.some((item) => item.tyId === operation.typeId);
        if (referenced && !operation.replacementTypeId)
          throw new Error(`Type "${operation.typeId}" is referenced; use Replace & delete`);
        assertReplacement(
          "type",
          operation.typeId,
          operation.replacementTypeId,
          next.typography.types.map((item) => item.id),
        );
        if (operation.replacementTypeId) {
          const replacementType = next.typography.types.find(
            (item) => item.id === operation.replacementTypeId,
          );
          if (!replacementType)
            throw new Error(`Unknown replacement type "${operation.replacementTypeId}"`);
          for (const recipe of next.typography.recipes)
            if (recipe.tyId === operation.typeId) {
              recipe.tyId = operation.replacementTypeId;
              if (!replacementType.variants.some((item) => item.id === recipe.variantId)) {
                recipe.variantId = replacementType.variants[0]!.id;
              }
            }
          for (const mapping of next.typography.tagMappings)
            if (mapping.tyId === operation.typeId) {
              mapping.tyId = operation.replacementTypeId;
              if (
                mapping.variantId &&
                !replacementType.variants.some((item) => item.id === mapping.variantId)
              )
                mapping.variantId = replacementType.variants[0]?.id;
            }
        }
        next.typography.types = next.typography.types.filter(
          (item) => item.id !== operation.typeId,
        );
        delete next.typography.generator.byType[operation.typeId];
        next.typography.recipes = next.typography.recipes.filter(
          (item) => item.tyId !== operation.typeId || Boolean(operation.replacementTypeId),
        );
        dedupeTypographyRecipes(next);
        break;
      }
      case "upsert-typography-variant": {
        const type = next.typography.types.find((item) => item.id === operation.typeId);
        if (!type) throw new Error(`Unknown typography type "${operation.typeId}"`);
        const exists = type.variants.some((item) => item.id === operation.variant.id);
        upsert(type.variants, (item) => item.id === operation.variant.id, operation.variant);
        if (!exists)
          for (const weight of next.typography.weights.filter((item) =>
            type.enabledWeightIds.includes(item.id),
          ))
            next.typography.recipes.push(
              createTypographyRecipe(next, operation.typeId, operation.variant.id, weight.id),
            );
        break;
      }
      case "delete-typography-variant": {
        const type = next.typography.types.find((item) => item.id === operation.typeId);
        if (!type) throw new Error(`Unknown typography type "${operation.typeId}"`);
        if (type.variants.length === 1)
          throw new Error("A typography type must keep at least one variant");
        const recipes = next.typography.recipes.filter(
          (item) => item.tyId === operation.typeId && item.variantId === operation.variantId,
        );
        const mapped = next.typography.tagMappings.some(
          (item) => item.tyId === operation.typeId && item.variantId === operation.variantId,
        );
        if ((recipes.length || mapped) && !operation.replacementVariantId)
          throw new Error(`Variant "${operation.variantId}" is referenced; use Replace & delete`);
        assertReplacement(
          "variant",
          operation.variantId,
          operation.replacementVariantId,
          type.variants.map((item) => item.id),
        );
        if (operation.replacementVariantId)
          for (const recipe of recipes)
            remapTypographyRecipe(
              recipe,
              "variantId",
              operation.variantId,
              operation.replacementVariantId,
            );
        if (operation.replacementVariantId)
          for (const mapping of next.typography.tagMappings)
            if (mapping.tyId === operation.typeId && mapping.variantId === operation.variantId)
              mapping.variantId = operation.replacementVariantId;
        type.variants = type.variants.filter((item) => item.id !== operation.variantId);
        dedupeTypographyRecipes(next);
        break;
      }
      case "upsert-typography-weight": {
        const exists = next.typography.weights.some((item) => item.id === operation.weight.id);
        upsert(
          next.typography.weights,
          (item) => item.id === operation.weight.id,
          operation.weight,
        );
        if (!exists)
          for (const type of next.typography.types) {
            type.enabledWeightIds.push(operation.weight.id);
            for (const variant of type.variants) {
              next.typography.recipes.push(
                createTypographyRecipe(next, type.id, variant.id, operation.weight.id),
              );
            }
          }
        break;
      }
      case "delete-typography-weight": {
        if (next.typography.weights.length === 1)
          throw new Error("Typography must keep at least one weight");
        const recipes = next.typography.recipes.filter(
          (item) => item.weightId === operation.weightId,
        );
        const mapped = next.typography.tagMappings.some(
          (item) => item.weightId === operation.weightId,
        );
        if ((recipes.length || mapped) && !operation.replacementWeightId)
          throw new Error(`Weight "${operation.weightId}" is referenced; use Replace & delete`);
        assertReplacement(
          "weight",
          operation.weightId,
          operation.replacementWeightId,
          next.typography.weights.map((item) => item.id),
        );
        if (operation.replacementWeightId)
          for (const recipe of recipes)
            remapTypographyRecipe(
              recipe,
              "weightId",
              operation.weightId,
              operation.replacementWeightId,
            );
        if (operation.replacementWeightId)
          for (const mapping of next.typography.tagMappings)
            if (mapping.weightId === operation.weightId)
              mapping.weightId = operation.replacementWeightId;
        next.typography.weights = next.typography.weights.filter(
          (item) => item.id !== operation.weightId,
        );
        for (const type of next.typography.types)
          type.enabledWeightIds = type.enabledWeightIds
            .map((weightId) =>
              weightId === operation.weightId && operation.replacementWeightId
                ? operation.replacementWeightId
                : weightId,
            )
            .filter(
              (weightId, index, list) =>
                weightId !== operation.weightId && list.indexOf(weightId) === index,
            );
        for (const mapping of Object.values(next.settings.targets.figmaFontMappings ?? {}))
          delete mapping.stylesByWeight[operation.weightId];
        dedupeTypographyRecipes(next);
        break;
      }
      case "set-typography-generator": {
        next.typography.generator = structuredClone(operation.generator);
        const manual = next.typography.recipes.filter((item) => item.provenance !== "generated");
        const manualKeys = new Set(
          manual.map((item) => `${item.tyId}:${item.variantId}:${item.weightId}`),
        );
        next.typography.recipes = [
          ...manual,
          ...operation.generatedRecipes.filter(
            (item) => !manualKeys.has(`${item.tyId}:${item.variantId}:${item.weightId}`),
          ),
        ];
        break;
      }
      case "set-typography-recipe":
        upsert(
          next.typography.recipes,
          (item) =>
            item.tyId === operation.recipe.tyId &&
            item.variantId === operation.recipe.variantId &&
            item.weightId === operation.recipe.weightId,
          operation.recipe,
        );
        break;
      case "set-typography-tag-mappings":
        next.typography.tagMappings = structuredClone(operation.mappings);
        break;
      case "set-agent-policy":
        next.agentPolicy = structuredClone(operation.policy);
        break;
    }
  }
  reconcileInteractionMappings(next);
  return next;
}
