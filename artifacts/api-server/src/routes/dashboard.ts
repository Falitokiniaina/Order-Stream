import { Router } from "express";
import { db, pool, commandesTable, commandeItemsTable, articlesTable } from "@workspace/db";
import { eq, and, sql, gte } from "drizzle-orm";

const router = Router();

router.get("/events/:eventId/dashboard", async (req, res) => {
  const eventId = parseInt(req.params.eventId);
  if (isNaN(eventId)) return res.status(400).json({ error: "Invalid eventId" });

  try {
    // Revenue stats (from paid orders)
    const revenueResult = await db.select({
      ca_total: sql<number>`COALESCE(SUM(CAST(${commandesTable.montant_total} AS NUMERIC)), 0)`,
      ca_cb: sql<number>`COALESCE(SUM(CAST(${commandesTable.paye_cb} AS NUMERIC)), 0)`,
      ca_especes: sql<number>`COALESCE(SUM(CAST(${commandesTable.paye_especes} AS NUMERIC)), 0)`,
      ca_cheque: sql<number>`COALESCE(SUM(CAST(${commandesTable.paye_cheque} AS NUMERIC)), 0)`,
    }).from(commandesTable)
      .where(and(
        eq(commandesTable.evenement_id, eventId),
        sql`${commandesTable.statut} IN ('payee', 'livree_partiellement', 'livree')`
      ));

    // Order counts by status
    const countResult = await db.select({
      statut: commandesTable.statut,
      count: sql<number>`COUNT(*)`,
    }).from(commandesTable)
      .where(eq(commandesTable.evenement_id, eventId))
      .groupBy(commandesTable.statut);

    const counts: Record<string, number> = {};
    for (const row of countResult) {
      counts[row.statut] = Number(row.count);
    }

    // Top articles by quantity sold
    const topArticlesResult = await db.select({
      article_id: commandeItemsTable.article_id,
      nom: articlesTable.nom,
      total_vendu: sql<number>`COALESCE(SUM(${commandeItemsTable.quantite}), 0)`,
      chiffre_affaires: sql<number>`COALESCE(SUM(${commandeItemsTable.quantite} * CAST(${commandeItemsTable.prix_unitaire} AS NUMERIC)), 0)`,
    }).from(commandeItemsTable)
      .innerJoin(commandesTable, eq(commandeItemsTable.commande_id, commandesTable.id))
      .innerJoin(articlesTable, eq(commandeItemsTable.article_id, articlesTable.id))
      .where(and(
        eq(commandesTable.evenement_id, eventId),
        sql`${commandesTable.statut} IN ('payee', 'livree_partiellement', 'livree')`
      ))
      .groupBy(commandeItemsTable.article_id, articlesTable.nom)
      .orderBy(sql`SUM(${commandeItemsTable.quantite}) DESC`)
      .limit(10);

    const revenue = revenueResult[0];

    res.json({
      ca_total: Number(revenue.ca_total),
      ca_cb: Number(revenue.ca_cb),
      ca_especes: Number(revenue.ca_especes),
      ca_cheque: Number(revenue.ca_cheque),
      nb_commandes_en_attente: counts["en_attente"] ?? 0,
      nb_commandes_reservees: counts["reservee"] ?? 0,
      nb_commandes_payees: counts["payee"] ?? 0,
      nb_commandes_livrees_partiellement: counts["livree_partiellement"] ?? 0,
      nb_commandes_livrees: counts["livree"] ?? 0,
      nb_commandes_expirees: counts["expiree"] ?? 0,
      top_articles: topArticlesResult.map(a => ({
        article_id: a.article_id,
        nom: a.nom,
        total_vendu: Number(a.total_vendu),
        chiffre_affaires: Number(a.chiffre_affaires),
      })),
    });
  } catch (err) {
    req.log.error({ err }, "Dashboard error");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.get("/events/:eventId/orders/summary", async (req, res) => {
  const eventId = parseInt(req.params.eventId);
  if (isNaN(eventId)) return res.status(400).json({ error: "Invalid eventId" });

  try {
    // Expire old reservations first
    await db.update(commandesTable)
      .set({ statut: "expiree" })
      .where(and(
        eq(commandesTable.evenement_id, eventId),
        eq(commandesTable.statut, "reservee"),
        sql`${commandesTable.expiration_reservation} < NOW()`
      ));

    const countResult = await db.select({
      statut: commandesTable.statut,
      count: sql<number>`COUNT(*)`,
    }).from(commandesTable)
      .where(eq(commandesTable.evenement_id, eventId))
      .groupBy(commandesTable.statut);

    const counts: Record<string, number> = {};
    for (const row of countResult) {
      counts[row.statut] = Number(row.count);
    }

    // Delivered today
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const [livreedAujourdhuiResult] = await db.select({
      count: sql<number>`COUNT(*)`
    }).from(commandesTable)
      .where(and(
        eq(commandesTable.evenement_id, eventId),
        eq(commandesTable.statut, "livree"),
        gte(commandesTable.updated_at, today)
      ));

    // Articles to prepare (non-delivered items in paid orders)
    const [articlesResult] = await db.select({
      total: sql<number>`COALESCE(SUM(${commandeItemsTable.quantite}), 0)`
    }).from(commandeItemsTable)
      .innerJoin(commandesTable, eq(commandeItemsTable.commande_id, commandesTable.id))
      .where(and(
        eq(commandesTable.evenement_id, eventId),
        eq(commandeItemsTable.statut_livraison, "non_livre"),
        sql`${commandesTable.statut} IN ('payee', 'livree_partiellement')`
      ));

    res.json({
      en_attente: counts["en_attente"] ?? 0,
      reservee: counts["reservee"] ?? 0,
      payee: counts["payee"] ?? 0,
      livree_partiellement: counts["livree_partiellement"] ?? 0,
      livree: counts["livree"] ?? 0,
      expiree: counts["expiree"] ?? 0,
      livrees_aujourd_hui: Number(livreedAujourdhuiResult?.count ?? 0),
      articles_a_preparer: Number(articlesResult?.total ?? 0),
    });
  } catch (err) {
    req.log.error({ err }, "Orders summary error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Bilan de fin d'événement : toutes les données du rapport PDF « une page » de l'admin.
// Une commande compte comme vendue dès qu'elle est encaissée (payée, livrée partiellement ou livrée).
const STATUTS_ENCAISSES = "('payee', 'livree_partiellement', 'livree')";

router.get("/events/:eventId/bilan", async (req, res) => {
  const eventId = parseInt(req.params.eventId);
  if (isNaN(eventId)) return res.status(400).json({ error: "Invalid eventId" });

  try {
    const eventResult = await pool.query(
      `SELECT id, nom, slug_url FROM evenements WHERE id = $1`,
      [eventId],
    );
    const evenement = eventResult.rows[0];
    if (!evenement) return res.status(404).json({ error: "Event not found" });

    const [totaux, statuts, articles, heures, preparateurs, supprimees] = await Promise.all([
      pool.query(
        `SELECT
           COUNT(*)::int AS nb,
           COALESCE(SUM(montant_total), 0)::float AS ca_total,
           COALESCE(SUM(paye_cb), 0)::float AS ca_cb,
           COALESCE(SUM(paye_especes), 0)::float AS ca_especes,
           COALESCE(SUM(paye_cheque), 0)::float AS ca_cheque,
           COALESCE(AVG(montant_total), 0)::float AS moyen,
           COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY montant_total), 0)::float AS median,
           COALESCE(MIN(montant_total), 0)::float AS min,
           COALESCE(MAX(montant_total), 0)::float AS max,
           MIN(created_at) AS premiere,
           MAX(created_at) AS derniere
         FROM commandes
         WHERE evenement_id = $1 AND statut IN ${STATUTS_ENCAISSES}`,
        [eventId],
      ),
      pool.query(
        `SELECT statut, COUNT(*)::int AS nb FROM commandes WHERE evenement_id = $1 GROUP BY statut`,
        [eventId],
      ),
      pool.query(
        `SELECT a.id AS article_id, a.nom, a.prix::float AS prix, a.stock_total AS stock_initial,
                COALESCE(SUM(ci.quantite), 0)::int AS vendu,
                COALESCE(SUM(ci.quantite * ci.prix_unitaire), 0)::float AS chiffre_affaires
         FROM articles a
         LEFT JOIN commande_items ci ON ci.article_id = a.id
           AND ci.commande_id IN (
             SELECT id FROM commandes WHERE evenement_id = $1 AND statut IN ${STATUTS_ENCAISSES}
           )
         WHERE a.evenement_id = $1
         GROUP BY a.id, a.nom, a.prix, a.stock_total, a.display_order
         ORDER BY vendu DESC, a.display_order ASC, a.nom ASC`,
        [eventId],
      ),
      pool.query(
        `SELECT to_char(date_trunc('hour', created_at AT TIME ZONE 'Europe/Paris'), 'YYYY-MM-DD"T"HH24:00') AS heure,
                COUNT(*)::int AS nb_commandes,
                COALESCE(SUM(montant_total), 0)::float AS chiffre_affaires
         FROM commandes
         WHERE evenement_id = $1 AND statut IN ${STATUTS_ENCAISSES}
         GROUP BY 1
         ORDER BY 1`,
        [eventId],
      ),
      pool.query(
        `SELECT p.nom, COUNT(*)::int AS nb_commandes
         FROM commandes c
         JOIN preparateurs p ON p.id = c.preparateur_id
         WHERE c.evenement_id = $1 AND c.statut IN ${STATUTS_ENCAISSES}
         GROUP BY p.nom
         ORDER BY nb_commandes DESC, p.nom ASC`,
        [eventId],
      ),
      pool.query(
        `SELECT COUNT(*)::int AS nb FROM commandes_supprimees WHERE evenement_id = $1`,
        [eventId],
      ),
    ]);

    const t = totaux.rows[0];
    const counts: Record<string, number> = {};
    for (const row of statuts.rows) counts[row.statut] = Number(row.nb);
    const nbArticlesVendus = articles.rows.reduce((sum, a) => sum + Number(a.vendu), 0);
    const nbPayees = Number(t.nb);

    res.json({
      evenement: { id: evenement.id, nom: evenement.nom, slug_url: evenement.slug_url },
      genere_le: new Date().toISOString(),
      premiere_commande: t.premiere ? new Date(t.premiere).toISOString() : null,
      derniere_commande: t.derniere ? new Date(t.derniere).toISOString() : null,
      ca_total: Number(t.ca_total),
      ca_cb: Number(t.ca_cb),
      ca_especes: Number(t.ca_especes),
      ca_cheque: Number(t.ca_cheque),
      nb_commandes_payees: nbPayees,
      nb_commandes_livrees: counts["livree"] ?? 0,
      nb_commandes_livrees_partiellement: counts["livree_partiellement"] ?? 0,
      nb_commandes_non_livrees: counts["payee"] ?? 0,
      nb_commandes_expirees: counts["expiree"] ?? 0,
      nb_commandes_abandonnees: (counts["en_attente"] ?? 0) + (counts["reservee"] ?? 0),
      nb_commandes_supprimees: Number(supprimees.rows[0]?.nb ?? 0),
      nb_articles_vendus: nbArticlesVendus,
      panier_moyen: Number(t.moyen),
      panier_median: Number(t.median),
      panier_min: Number(t.min),
      panier_max: Number(t.max),
      articles_par_commande: nbPayees > 0 ? nbArticlesVendus / nbPayees : 0,
      articles: articles.rows.map(a => ({
        article_id: a.article_id,
        nom: a.nom,
        prix: Number(a.prix),
        stock_initial: Number(a.stock_initial),
        vendu: Number(a.vendu),
        reste: Math.max(0, Number(a.stock_initial) - Number(a.vendu)),
        chiffre_affaires: Number(a.chiffre_affaires),
      })),
      ventes_par_heure: heures.rows.map(h => ({
        heure: h.heure,
        nb_commandes: Number(h.nb_commandes),
        chiffre_affaires: Number(h.chiffre_affaires),
      })),
      preparateurs: preparateurs.rows.map(p => ({ nom: p.nom, nb_commandes: Number(p.nb_commandes) })),
    });
  } catch (err) {
    req.log.error({ err }, "Bilan error");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
