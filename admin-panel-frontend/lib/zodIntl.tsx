import { useFormatter, useTranslations } from "next-intl";
import type { ZodErrorMap } from "zod";

// Replacer used when stringifying values that may include bigint
const jsonStringifyReplacer = (_: string, value: unknown): unknown => {
  if (typeof value === "bigint") {
    return value.toString();
  }

  return value;
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null) return false;

  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) return false;
  }

  return true;
};

const getKeyAndValues = (
  param: unknown,
  defaultKey: string
): {
  values: Record<string, unknown>;
  key: string;
} => {
  if (typeof param === "string") return { key: param, values: {} };

  if (isRecord(param)) {
    const key =
      "key" in param && typeof param.key === "string" ? param.key : defaultKey;
    const values =
      "values" in param && isRecord(param.values) ? param.values : {};

    return { key, values };
  }

  return { key: defaultKey, values: {} };
};

// Type name of the received value, matching the "types.*" translation keys
const getInputType = (input: unknown): string => {
  if (input === null) return "null";
  if (Array.isArray(input)) return "array";
  if (input instanceof Date) return "date";
  if (input instanceof Map) return "map";
  if (input instanceof Set) return "set";
  if (typeof input === "number") {
    if (Number.isNaN(input)) return "nan";
    return Number.isInteger(input) ? "integer" : "float";
  }

  return typeof input;
};

export type MakeZodI18nMap = (option?: ZodI18nMapOption) => ZodErrorMap;

// Relaxed translation function signature compatible with next-intl 't'
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TranslationFn = (key: string, values?: Record<string, any>) => string;

export type ZodI18nMapOption = {
  t?: TranslationFn;
  ns?: string | readonly string[];
  handlePath?: HandlePathOption | false;
};

export type HandlePathOption = {
  context?: string;
  ns?: string | readonly string[];
  keyPrefix?: string;
};

const defaultNs = "zod";

export const useMakeZodI18nMap: MakeZodI18nMap = (option) => {
  const translations = useTranslations(defaultNs);
  const format = useFormatter();

  return (issue) => {
    const {
      t,
      ns,
      handlePath,
    }: {
      t: TranslationFn;
      ns: string | readonly string[];
      handlePath: (HandlePathOption & { context: string }) | null;
    } = {
      t: translations,
      ns: defaultNs,
      ...option,
      handlePath:
        option?.handlePath !== false
          ? {
              context: "with_path",
              ns: option?.ns ?? defaultNs,
              keyPrefix: undefined,
              ...option?.handlePath,
            }
          : null,
    };

    // undefined means "use the default zod message"
    let message: string | undefined;

    const issuePath = issue.path ?? [];
    const path =
      issuePath.length > 0 && !!handlePath
        ? {
            context: handlePath.context,
            path: t(
              [handlePath.keyPrefix, issuePath.join(".")]
                .filter(Boolean)
                .join("."),
              {
                defaultValue: issuePath.join("."),
              }
            ),
          }
        : {};

    switch (issue.code) {
      case "invalid_type": {
        const expected = issue.expected === "int" ? "integer" : issue.expected;

        if (issue.input === undefined) {
          message = t("errors.invalid_type_received_undefined", { ...path });
        } else if (expected === "date" && issue.input instanceof Date) {
          message = t("errors.invalid_date", { ...path });
        } else {
          const received = getInputType(issue.input);
          message = t("errors.invalid_type", {
            expected: t(`types.${expected}`, { defaultValue: expected }),
            received: t(`types.${received}`, { defaultValue: received }),
            ...path,
          });
        }
        break;
      }
      case "invalid_value":
        if (issue.values.length === 1) {
          message = t("errors.invalid_literal", {
            expected: JSON.stringify(issue.values[0], jsonStringifyReplacer),
            ...path,
          });
        } else {
          message = t("errors.invalid_enum_value", {
            options: format.list(issue.values.map(String), {
              type: "disjunction",
            }),
            received: String(issue.input),
            ...path,
          });
        }
        break;
      case "unrecognized_keys":
        message = t("errors.unrecognized_keys", {
          keys: format.list(issue.keys, { type: "disjunction" }),
          count: issue.keys.length,
          ...path,
        });
        break;
      case "invalid_union":
        message = t("errors.invalid_union", { ...path });
        break;
      case "invalid_format":
        if (issue.format === "starts_with") {
          message = t("errors.invalid_string.startsWith", {
            startsWith: String(issue.prefix),
            ...path,
          });
        } else if (issue.format === "ends_with") {
          message = t("errors.invalid_string.endsWith", {
            endsWith: String(issue.suffix),
            ...path,
          });
        } else {
          message = t(`errors.invalid_string.${issue.format}`, {
            validation: t(`validations.${issue.format}`, {
              defaultValue: issue.format,
            }),
            ...path,
          });
        }
        break;
      case "too_small":
      case "too_big": {
        const type = issue.origin === "int" ? "number" : issue.origin;
        const limit =
          issue.code === "too_small" ? issue.minimum : issue.maximum;
        const bound = type === "date" ? new Date(Number(limit)) : limit;
        const kind = issue.exact
          ? "exact"
          : issue.inclusive
            ? "inclusive"
            : "not_inclusive";
        const value =
          bound instanceof Date
            ? format.dateTime(bound, {
                year: "numeric",
                month: "short",
                day: "numeric",
              })
            : bound;

        message = t(`errors.${issue.code}.${type}.${kind}`, {
          [issue.code === "too_small" ? "minimum" : "maximum"]: value,
          count: typeof bound === "number" ? bound : undefined,
          ...path,
        });
        break;
      }
      case "custom": {
        const { key, values } = getKeyAndValues(
          issue.params?.i18n,
          ns + ".errors.custom"
        );

        message = t(key, { ...values, ...path });
        break;
      }
      case "not_multiple_of":
        message = t("errors.not_multiple_of", {
          multipleOf: issue.divisor,
          ...path,
        });
        break;
      default:
    }

    return message === undefined ? undefined : { message };
  };
};