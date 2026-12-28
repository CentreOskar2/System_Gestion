const dh = (value) => {
  const rounded = Math.round(Number(value) || 0)
  return `${rounded < 0 ? '−' : ''}${Math.abs(rounded).toLocaleString('fr-FR')} DH`
}

function Money({ value }) {
  return <td className={Math.round(value) < 0 ? 'is-negative' : undefined}>{dh(value)}</td>
}

// Tous les cycles côte à côte, pour le mois affiché. La dernière ligne reprend
// les totaux des cartes : la somme des lignes doit y tomber juste.
export default function CycleTable({ rows, selected, onSelect, monthLabel, common, total, withSalaries }) {
  return (
    <section className="panel db-cycles" aria-label="Répartition par cycle">
      <div className="panel__head">
        <div>
          <h2>Par cycle</h2>
          <p>Ce que chaque cycle rapporte — {monthLabel}</p>
        </div>
      </div>
      <div className="db-cycles__scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Cycle</th>
              <th scope="col">Élèves actifs</th>
              <th scope="col">Encaissé</th>
              <th scope="col">Reste à payer</th>
              <th scope="col">En retard</th>
              <th scope="col">Payé pour le mois</th>
              <th scope="col">Salaires</th>
              <th scope="col">Charges</th>
              <th scope="col">Bénéfice</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className={row.id === selected ? 'is-selected' : undefined}>
                <th scope="row">
                  <button type="button" aria-pressed={row.id === selected} onClick={() => onSelect(row.id === selected ? '' : row.id)}>
                    {row.name}
                  </button>
                </th>
                <td>{row.students.active}</td>
                <Money value={row.collected} />
                <Money value={row.remaining} />
                <td>{row.late}</td>
                <Money value={row.ca} />
                <Money value={row.salaries} />
                <td>—</td>
                <Money value={row.result} />
              </tr>
            ))}
            <tr className="is-common">
              <th scope="row">Commun au centre</th>
              <td>—</td>
              <td>—</td>
              <td>—</td>
              <td>—</td>
              <td>—</td>
              <Money value={common.salaries} />
              <Money value={common.charges} />
              <Money value={-(common.salaries + common.charges)} />
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <td>{total.active}</td>
              <Money value={total.collected} />
              <Money value={total.remaining} />
              <td>{total.late}</td>
              <Money value={total.ca} />
              <Money value={total.salaries} />
              <Money value={common.charges} />
              <Money value={total.net} />
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="db-cycles__note">
        Bénéfice d’un cycle = payé pour le mois − salaires de ses groupes.{' '}
        {withSalaries
          ? 'Un salaire fixe est partagé à parts égales entre les groupes du professeur.'
          : 'Les salaires sont une charge du centre : ils ne sont pas comptés sur une seule succursale.'}{' '}
        Les charges (loyer, électricité…) n’ont pas de cycle. Un élève inscrit en scolarité et en formation figure sur
        les deux lignes, mais une seule fois dans le total.
      </p>
    </section>
  )
}
