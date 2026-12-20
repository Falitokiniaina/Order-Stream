import { pgTable, serial, integer, text, timestamp, numeric, jsonb } from "drizzle-orm/pg-core";
import { evenementsTable } from "./evenements";

// Journal des commandes supprimées depuis l'admin d'un événement.
// La commande est retirée des tables actives (stock libéré, nom réutilisable),
// mais une copie complète est conservée ici avec l'observation obligatoire saisie.
export const commandesSupprimeesTable = pgTable("commandes_supprimees", {
  id: serial("id").primaryKey(),
  evenement_id: integer("evenement_id").notNull().references(() => evenementsTable.id, { onDelete: "cascade" }),
  commande_id: integer("commande_id").notNull(),
  nom_commande: text("nom_commande").notNull(),
  statut: text("statut").notNull(),
  montant_total: numeric("montant_total", { precision: 10, scale: 2 }).notNull().default("0"),
  paye_cb: numeric("paye_cb", { precision: 10, scale: 2 }).notNull().default("0"),
  paye_especes: numeric("paye_especes", { precision: 10, scale: 2 }).notNull().default("0"),
  paye_cheque: numeric("paye_cheque", { precision: 10, scale: 2 }).notNull().default("0"),
  preparateur_nom: text("preparateur_nom"),
  // Lignes de la commande au moment de la suppression : [{ article_id, article_nom, quantite, prix_unitaire, statut_livraison }]
  items: jsonb("items").notNull().default([]),
  commande_created_at: timestamp("commande_created_at", { withTimezone: true }),
  observation: text("observation").notNull(),
  supprimee_at: timestamp("supprimee_at", { withTimezone: true }).notNull().defaultNow(),
});

export type CommandeSupprimee = typeof commandesSupprimeesTable.$inferSelect;
