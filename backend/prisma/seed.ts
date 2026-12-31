import { PrismaClient } from '@prisma/client';
import { countries } from './seeds/countries';
import { currencies } from './seeds/currencies';

const prisma = new PrismaClient();

async function main() {
  for (const currency of currencies) {
    await prisma.currency.upsert({ where: { code: currency.code }, create: currency, update: { name: currency.name, symbol: currency.symbol, decimalPlaces: currency.decimalPlaces } });
  }
  for (const country of countries) {
    await prisma.country.upsert({
      where: { code: country.code },
      create: { code: country.code, name: country.name, defaultCurrencyCode: country.currency, phoneDialCode: country.dial ?? null, defaultVatRate: country.legacyVat ?? null },
      update: { name: country.name, defaultCurrencyCode: country.currency, ...(country.dial ? { phoneDialCode: country.dial } : {}), ...(country.legacyVat !== undefined ? { defaultVatRate: country.legacyVat } : {}) },
    });
  }
  console.log(`Seeded ${countries.length} countries and ${currencies.length} currencies.`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => prisma.$disconnect());
