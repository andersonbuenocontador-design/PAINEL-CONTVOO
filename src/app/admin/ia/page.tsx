import Link from 'next/link';
import { exigirUsuario } from '@/lib/session';
import { listarIaEmpresas } from '@/lib/services/ia-acesso';
import { lerCampanha, listarInteresses } from '@/lib/services/ia-campanha';
import { formatarCnpj } from '@/lib/cnpj';
import { Avisos, CompetenciaSeletor, Topo, competenciaDe } from '../../components';
import { acaoAtenderInteresse, acaoIaLote, acaoIaUma, acaoSalvarCampanha } from './actions';
import { MarcarTodasIA } from './MarcarTodasIA';

const usd = (v: number | null) => (v == null ? '—' : `US$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** Contvoo AI como módulo: o escritório liga e desliga para cada empresa e acompanha o uso e o custo do mês (base para cobrar). */
export default async function ContvooAI({ searchParams }: { searchParams: Promise<{ competencia?: string; q?: string; so?: string; erro?: string; ok?: string }> }) {
  const u = await exigirUsuario('admin'); const sp = await searchParams; const comp = competenciaDe(sp.competencia);
  const so = sp.so === 'ativas' || sp.so === 'usaram' ? sp.so : ''; const q = (sp.q ?? '').trim();
  const [d, camp, pedidos] = await Promise.all([listarIaEmpresas(u, comp, { q, so }), lerCampanha(), listarInteresses(u)]);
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
    {pedidos.length > 0 && <div className="card"><h2>Pedidos para ativar ({pedidos.length})</h2>
      <p className="soon">Clientes que clicaram em &quot;Quero ativar&quot; na campanha. Ativar a empresa já marca o pedido como atendido.</p>
      <table><thead><tr><th>Empresa</th><th>Quem pediu</th><th>Quando</th><th>De onde</th><th></th></tr></thead><tbody>
        {pedidos.map((p) => (<tr key={p.id}><td><strong>{p.empresa}</strong></td><td>{p.usuario}<div className="soon">{p.email}</div></td>
          <td>{new Date(p.criadoEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })}</td>
          <td>{p.origem === 'painel' ? 'Tela inicial' : p.origem === 'robo' ? 'Robô' : 'Conciliação'}</td>
          <td><div className="row" style={{ gap: 8 }}>
            <form action={acaoIaUma}><input type="hidden" name="empresaId" value={p.empresaId} /><input type="hidden" name="voltar" value={volta} /><input type="hidden" name="ativa" value="1" /><button className="btn pri">Ativar</button></form>
            <form action={acaoAtenderInteresse}><input type="hidden" name="id" value={p.id} /><input type="hidden" name="voltar" value={volta} /><button className="btn">Já atendi</button></form></div></td></tr>))}</tbody></table></div>}
    <details className="card" open={!camp.ligada}><summary><strong>Campanha de venda no painel do cliente</strong> · <span className={`tag ${camp.ligada ? '' : 'off'}`}>{camp.ligada ? 'Ligada' : 'Desligada'}</span></summary>
      <p className="soon">Quando ligada, as empresas <strong>sem</strong> o módulo veem a apresentação do Contvoo AI: um cartão na tela inicial, uma faixa na conciliação e o robô do canto (que abre a apresentação em vez do chat). O botão registra um pedido que aparece acima. Quem já tem o módulo, e o escritório, não veem nada.</p>
      <form action={acaoSalvarCampanha} className="emp-form"><input type="hidden" name="voltar" value={volta} />
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" name="ligada" value="1" defaultChecked={camp.ligada} style={{ width: 'auto' }} /> Campanha ligada</label>
        <div className="grid">
          <div><label htmlFor="c-titulo">Título</label><input id="c-titulo" name="titulo" defaultValue={camp.titulo} maxLength={80} required /></div>
          <div><label htmlFor="c-botao">Texto do botão</label><input id="c-botao" name="botao" defaultValue={camp.botao} maxLength={40} required /></div>
          <div><label htmlFor="c-preco">Preço (opcional)</label><input id="c-preco" name="preco" defaultValue={camp.preco} maxLength={80} placeholder="ex.: R$ 99 por mês" /></div>
        </div>
        <label htmlFor="c-texto">Texto de apresentação</label><textarea id="c-texto" name="texto" defaultValue={camp.texto} maxLength={300} rows={2} />
        <label htmlFor="c-itens">Vantagens (uma por linha, até 6)</label><textarea id="c-itens" name="itens" defaultValue={camp.itens.join('\n')} rows={5} />
        <label htmlFor="c-nota">Aviso em letra pequena</label><textarea id="c-nota" name="nota" defaultValue={camp.nota} maxLength={240} rows={2} />
        <div className="row"><button className="btn pri">Salvar campanha</button></div></form></details>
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
