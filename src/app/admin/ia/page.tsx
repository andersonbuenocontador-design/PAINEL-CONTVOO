import Link from 'next/link';
import { exigirUsuario } from '@/lib/session';
import { listarIaEmpresas } from '@/lib/services/ia-acesso';
import { formatarCnpj } from '@/lib/cnpj';
import { Avisos, CompetenciaSeletor, Topo, competenciaDe } from '../../components';
import { acaoIaLote, acaoIaUma } from './actions';
import { MarcarTodasIA } from './MarcarTodasIA';

const usd = (v: number | null) => (v == null ? '—' : `US$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** Contvoo AI como módulo: o escritório liga e desliga para cada empresa e acompanha o uso e o custo do mês (base para cobrar). */
export default async function ContvooAI({ searchParams }: { searchParams: Promise<{ competencia?: string; q?: string; so?: string; erro?: string; ok?: string }> }) {
  const u = await exigirUsuario('admin'); const sp = await searchParams; const comp = competenciaDe(sp.competencia);
  const so = sp.so === 'ativas' || sp.so === 'usaram' ? sp.so : ''; const q = (sp.q ?? '').trim();
  const d = await listarIaEmpresas(u, comp, { q, so });
  const volta = `/admin/ia?${new URLSearchParams({ competencia: comp, ...(q ? { q } : {}), ...(so ? { so } : {}) })}`;
  return (<><Topo u={u} /><main>
    <h1>Contvoo AI — módulo por empresa</h1>
    <Avisos erro={sp.erro} ok={sp.ok} />
    <p className="soon">Escolha para quais empresas o Contvoo AI fica disponível. Quando <strong>ativo</strong>, a empresa passa a ter, no painel do cliente: as sugestões de categoria, cliente/fornecedor e nota na conciliação, a leitura das notas e documentos enviados e o assistente de dúvidas (o balão do robô). Quando <strong>desativado</strong>, nada disso aparece e nada é enviado ao Claude. Todas as empresas começam desativadas.</p>
    {!d.chaveLigada && <div className="msg-err">A chave do Claude não está ligada (falta a <code>ANTHROPIC_API_KEY</code> no Render): mesmo ativo aqui, nenhuma empresa consegue usar a IA.</div>}
    <div className="grid">
      <div className="card"><h2>Empresas com o módulo</h2><strong style={{ fontSize: '2rem' }}>{d.totalAtivas}</strong><span className="soon"> de {d.totalEmpresas} ativas</span></div>
      <div className="card"><h2>Uso em {comp.split('-')[1]}/{comp.split('-')[0]}</h2><span className="soon">{d.uso.linhas} lançamentos analisados · {d.uso.documentos} documentos lidos · {d.uso.perguntas} perguntas ao assistente</span></div>
      <div className="card"><h2>Custo aproximado do mês</h2><strong style={{ fontSize: '1.6rem' }}>{usd(d.uso.custoUsd)}</strong><span className="soon"> · modelo {d.modelo}</span></div>
    </div>
    <CompetenciaSeletor atual={comp} extra={{ ...(q ? { q } : {}), ...(so ? { so } : {}) }} />
    <form method="get" className="card row" style={{ alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
      <input type="hidden" name="competencia" value={comp} />
      <div><label htmlFor="q">Buscar empresa</label><input id="q" name="q" defaultValue={q} placeholder="nome ou CNPJ" /></div>
      <div><label htmlFor="so">Mostrar</label><select id="so" name="so" defaultValue={so}><option value="">Todas as empresas</option><option value="ativas">Só com o módulo ativo</option><option value="usaram">Só as que usaram no mês</option></select></div>
      <button>Filtrar</button>{(q || so) && <Link href={`/admin/ia?competencia=${comp}`}>Limpar</Link>}
    </form>
    <form id="lote" className="card row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <input type="hidden" name="voltar" value={volta} />
      <span>Nas empresas marcadas:</span>
      <button className="btn pri" formAction={acaoIaLote} name="ativa" value="1">Ativar o Contvoo AI</button>
      <button className="btn" formAction={acaoIaLote} name="ativa" value="0">Desativar</button>
    </form>
    <div className="card"><table><thead><tr><th style={{ width: 28 }}><MarcarTodasIA /></th><th>Empresa</th><th>Contvoo AI</th><th>Lançamentos</th><th>Documentos</th><th>Perguntas</th><th>Custo no mês</th><th></th></tr></thead><tbody>
      {d.empresas.map((e) => (<tr key={e.id}>
        <td><input type="checkbox" name="ids" value={e.id} form="lote" aria-label={`Marcar ${e.nome}`} style={{ width: 'auto' }} /></td>
        <td><strong>{e.nome}</strong><div className="soon">{formatarCnpj(e.cnpj)}</div></td>
        <td><span className={`tag ${e.ativa ? '' : 'off'}`}>{e.ativa ? 'Ativo' : 'Desativado'}</span>{e.ativa && e.ativadaEm && <div className="soon">desde {new Date(e.ativadaEm).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</div>}</td>
        <td>{e.uso.linhas || '—'}</td><td>{e.uso.documentos || '—'}</td><td>{e.uso.perguntas || '—'}</td><td>{e.uso.linhas || e.uso.documentos || e.uso.perguntas ? usd(e.uso.custoUsd) : '—'}</td>
        <td><form action={acaoIaUma}><input type="hidden" name="empresaId" value={e.id} /><input type="hidden" name="voltar" value={volta} /><input type="hidden" name="ativa" value={e.ativa ? '0' : '1'} />
          <button className={e.ativa ? 'btn' : 'btn pri'}>{e.ativa ? 'Desativar' : 'Ativar'}</button></form></td></tr>))}
      {!d.empresas.length && <tr><td colSpan={8} className="soon">Nenhuma empresa encontrada.</td></tr>}</tbody></table>
      {d.mostrando >= d.limite && <p className="soon">Mostrando as primeiras {d.limite}. Use a busca para achar uma empresa específica.</p>}</div>
  </main></>);
}
