/** Aliases are internal constants, never request input. Explicit dealer IDs take priority. */
export function dealerAssociationSql(electrician: string, dealer: string): string {
  return `(${electrician}."dealerId"::text = ${dealer}.id::text
    OR (${electrician}."dealerId" IS NULL AND (
      (NULLIF(BTRIM(${electrician}."fallbackDealerCode"), '') IS NOT NULL
        AND UPPER(BTRIM(${electrician}."fallbackDealerCode")) = UPPER(BTRIM(${dealer}."dealerCode")))
      OR (LENGTH(REGEXP_REPLACE(COALESCE(${electrician}."fallbackDealerPhone", ''), '\\D', '', 'g')) >= 10
        AND RIGHT(REGEXP_REPLACE(${electrician}."fallbackDealerPhone", '\\D', '', 'g'), 10)
          = RIGHT(REGEXP_REPLACE(${dealer}.phone, '\\D', '', 'g'), 10))
    )))`;
}
