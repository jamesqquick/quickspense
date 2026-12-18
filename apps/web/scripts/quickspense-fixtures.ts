export const fixtureUser = {
  id: "58dc32a5-6a39-4ea1-86f2-1380c4c93801",
  name: "Preview Reviewer",
  email: "test@test.com",
};

export function quickspenseFixtures(passwordHash: string) {
  const userId = fixtureUser.id;
  const timestamp = Date.parse("2026-12-01T12:00:00Z");
  const draftId = "58dc32a5-6a39-4ea1-86f2-1380c4c93811";
  const paidId = "58dc32a5-6a39-4ea1-86f2-1380c4c93812";

  return [
    {
      sql: `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
            VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT(id) DO NOTHING`,
      params: [userId, fixtureUser.name, fixtureUser.email, timestamp, timestamp],
    },
    {
      sql: `INSERT INTO accounts (id, user_id, account_id, provider_id, password, created_at, updated_at)
            SELECT ?, ?, ?, 'credential', ?, ?, ?
            WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE user_id = ? AND provider_id = 'credential')
            ON CONFLICT(id) DO NOTHING`,
      params: ["58dc32a5-6a39-4ea1-86f2-1380c4c93802", userId, userId, passwordHash, timestamp, timestamp, userId],
    },
    {
      sql: `INSERT INTO business_profiles (user_id, business_name, business_email)
            VALUES (?, 'Maple Street Studio', 'billing@example.test') ON CONFLICT(user_id) DO NOTHING`,
      params: [userId],
    },
    {
      sql: `INSERT INTO expenses (id, user_id, status, merchant, amount, expense_date, notes, error_message)
            VALUES (?, ?, 'active', 'Maple Street Office', 4295, '2026-12-01', 'Office supplies', NULL),
                   (?, ?, 'needs_review', 'North Pier Café', 1875, '2026-12-02', NULL, NULL),
                   (?, ?, 'failed', NULL, NULL, NULL, NULL, 'Receipt could not be processed.')
            ON CONFLICT(id) DO NOTHING`,
      params: [
        "58dc32a5-6a39-4ea1-86f2-1380c4c93804", userId,
        "58dc32a5-6a39-4ea1-86f2-1380c4c93805", userId,
        "58dc32a5-6a39-4ea1-86f2-1380c4c93806", userId,
      ],
    },
    {
      sql: `INSERT INTO invoices
              (id, user_id, invoice_number, pay_token, status, client_name, client_email,
               subtotal, total, due_date, issued_at, paid_at, manually_sent)
            VALUES (?, ?, 'DEMO-001', ?, 'draft', 'North Pier Books', 'books@example.test',
                    45000, 45000, '2027-01-15', NULL, NULL, 0),
                   (?, ?, 'DEMO-002', ?, 'paid', 'Juniper Studio', 'studio@example.test',
                    25000, 25000, '2026-12-15', '2026-12-01', '2026-12-08', 1)
            ON CONFLICT(id) DO NOTHING`,
      params: [
        draftId, userId, `qsi_${"0".repeat(63)}1`,
        paidId, userId, `qsi_${"0".repeat(63)}2`,
      ],
    },
    {
      sql: `INSERT INTO invoice_line_items (id, invoice_id, description, quantity, unit_price, line_total)
            VALUES (?, ?, 'Website design', 3, 15000, 45000),
                   (?, ?, 'Brand consultation', 2, 12500, 25000)
            ON CONFLICT(id) DO NOTHING`,
      params: [
        "58dc32a5-6a39-4ea1-86f2-1380c4c93813", draftId,
        "58dc32a5-6a39-4ea1-86f2-1380c4c93814", paidId,
      ],
    },
  ];
}
