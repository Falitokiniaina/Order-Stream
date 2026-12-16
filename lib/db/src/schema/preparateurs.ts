import { pgTable, serial, integer, text, timestamp } from "drizzle-orm/pg-core";
import { evenementsTable } from "./evenements";

// Liste des préparateurs d'un événement (fonction « Attribuer une carte de préparation »)
export const preparateursTable = pgTable("preparateurs", {
  id: serial("id").primaryKey(),
  evenement_id: integer("evenement_id").notNull().references(() => evenementsTable.id, { onDelete: "cascade" }),
  nom: text("nom").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type Preparateur = typeof preparateursTable.$inferSelect;
