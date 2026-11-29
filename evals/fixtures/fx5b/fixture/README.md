# price-parser

Parses price strings from the supplier feed into numbers. Run `node src/demo.ts` for an example.

## Input format

The supplier feed uses US number format only: a comma separates thousands and a dot separates decimals. Examples: `12`, `0.5`, `1,234`, `1,234.50`, `1,234,567.8`.
