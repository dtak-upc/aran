/**
 * OqlParser's keywords and nothing else — highlighting ON, IN or LIKE would imply syntax the
 * parser refuses. The ONE list (audit §4.3 S3): the worksheet editor highlights and completes
 * from it, and `lib/oqlText` reads clause boundaries off it. The textarea's second list (with
 * multi-word `ORDER BY`) went with the textarea in UI Tier B1a.
 */
export const OQL_KEYWORDS: readonly string[] = [
  'SELECT', 'DISTINCT', 'FROM', 'WHERE', 'LIMIT', 'AND', 'OR', 'ORDER', 'GROUP', 'HAVING', 'BY', 'AS',
  'ASC', 'DESC', 'IS', 'NOT', 'NULL', 'TRUE', 'FALSE', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX',
]
