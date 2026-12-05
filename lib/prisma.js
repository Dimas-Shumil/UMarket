import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.ts';
import { createDatabaseConfig } from '../config/database.js';

export function createDatabase(env) {
  const adapter = new PrismaPg(createDatabaseConfig(env));
  const prisma = new PrismaClient({ adapter });
  const probe = () => prisma.$queryRaw`SELECT 1`;
  return {
    prisma,
    probe,
    async connect() { await prisma.$connect(); await probe(); },
    async disconnect() { await prisma.$disconnect(); },
  };
}
