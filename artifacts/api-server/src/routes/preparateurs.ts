import { Router } from "express";
import { db, preparateursTable } from "@workspace/db";
import { eq, asc } from "drizzle-orm";

// Liste des préparateurs d'un événement (fonction « Attribuer une carte de préparation »)
const router = Router();

const toDto = (p: typeof preparateursTable.$inferSelect) => ({
  id: p.id,
  evenement_id: p.evenement_id,
  nom: p.nom,
});

router.get("/events/:eventId/preparateurs", async (req, res) => {
  const eventId = parseInt(req.params.eventId);
  if (isNaN(eventId)) { res.status(400).json({ error: "Invalid eventId" }); return; }

  try {
    const rows = await db.select().from(preparateursTable)
      .where(eq(preparateursTable.evenement_id, eventId))
      .orderBy(asc(preparateursTable.nom));
    res.json(rows.map(toDto));
  } catch (err) {
    req.log.error({ err }, "List preparateurs error");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/events/:eventId/preparateurs", async (req, res) => {
  const eventId = parseInt(req.params.eventId);
  if (isNaN(eventId)) { res.status(400).json({ error: "Invalid eventId" }); return; }

  const nom = typeof req.body?.nom === "string" ? req.body.nom.trim() : "";
  if (!nom) { res.status(400).json({ error: "nom required" }); return; }

  try {
    const [created] = await db.insert(preparateursTable).values({ evenement_id: eventId, nom }).returning();
    res.status(201).json(toDto(created));
  } catch (err) {
    req.log.error({ err }, "Create preparateur error");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.patch("/preparateurs/:id", async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const nom = typeof req.body?.nom === "string" ? req.body.nom.trim() : "";
  if (!nom) { res.status(400).json({ error: "nom required" }); return; }

  try {
    const [updated] = await db.update(preparateursTable).set({ nom }).where(eq(preparateursTable.id, id)).returning();
    if (!updated) { res.status(404).json({ error: "Preparateur not found" }); return; }
    res.json(toDto(updated));
  } catch (err) {
    req.log.error({ err }, "Update preparateur error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// Les commandes attribuées repassent à « non attribuée » (ON DELETE SET NULL)
router.delete("/preparateurs/:id", async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  try {
    await db.delete(preparateursTable).where(eq(preparateursTable.id, id));
    res.status(204).end();
  } catch (err) {
    req.log.error({ err }, "Delete preparateur error");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
