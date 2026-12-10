import Link from 'next/link';
import { exigirUsuario } from '@/lib/session';
import { listarConciliacoesEscritorio } from '@/lib/services/conciliacao';
import { usoIAdoMes } from '@/lib/services/ia-conciliacao';
import { CompetenciaSeletor, Topo, competenciaDe } from '../../components';

const ROT = { revisao: 'Cliente preenchendo', enviada: 'Aguardando conferência', devolvida: 'Devolvida ao cliente', concluida: 'Concluída' } as const;
export default async function Conciliacoes({ searchParams }: { searchParams: Promise<{ competencia?: string; so?: string }> }) {
  const u = await exigirUsuario('admin'); const sp = await searchParams; const comp = competenciaDe(sp.competencia);
  const [fila, ia] = await Promise.all([listarConciliacoesEscritorio(u, comp), usoIAdoMes(u, new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7))]);
  const por = (s: string) => fila.filter((f) => f.status === s).length;
  const lista = sp.so ? fila.filter((f) => f.status === sp.so) : fila;
  return (<><Topo u={u} /><main><h1>Conciliações da competência</h1><CompetenciaSeletor atual={comp} />
    <div className="grid">{(['enviada', 'devolvida', 'revisao', 'concluida'] as const).map((s) => (
      <Link key={s} href={`/admin/conciliacoes?competencia=${comp}&so=${s}`} className="card" style={{ color: 'inherit', textDecoration: 'none' }}><h2>{ROT[s]}</h2><strong style={{ fontSize: '2rem' }}>{por(s)}</strong></Link>))}</div>
    <p className="soon">{ia.ligada
      ? <>Contvoo AI com o Claude: <strong>{ia.empresasAtivas} de {ia.empresasTotal} empresas com o módulo ativo</strong> ({ia.modelo}). Neste mês: {ia.linhas} lançamento(s) analisados, {ia.documentos} documento(s) lido(s), {ia.perguntas} pergunta(s) ao assistente{ia.custoUsd != null ? <> · custo aproximado US$ {ia.custoUsd.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</> : null}. <Link href="/admin/ia">Ativar ou desativar por empresa</Link></>
      : <>Contvoo AI com o Claude: <strong>desligado</strong>. Para ligar, coloque a chave da API da Anthropic em ANTHROPIC_API_KEY (Render → Environment) e ative as empresas em <Link href="/admin/ia">Contvoo AI</Link>.</>}</p>
    <p><Link href={`/admin/conciliacoes?competencia=${comp}`}>Mostrar todas</Link> · <a href={`/api/conciliacao/fila?competencia=${comp}`}>Exportar lista (Excel)</a></p>
    <div className="card"><table><thead><tr><th>Empresa</th><th>Situação</th><th>Movimentações</th><th>Sem conta</th><th>Para revisar</th><th>Correções pedidas</th><th></th></tr></thead><tbody>
      {lista.map((f) => (<tr key={f.id}><td>{f.razao_social}</td><td><span className={`tag ${f.status === 'enviada' ? '' : 'off'}`}>{ROT[f.status]}</span>{f.enviada_em && f.status === 'enviada' && <div className="soon">enviada em {new Date(f.enviada_em).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</div>}</td>
        <td>{f.linhas}</td><td>{f.sem_conta}</td><td>{f.nao_rev}</td><td>{f.correcoes}</td><td><Link href={`/admin/empresas/${f.id}/extratos?competencia=${comp}`}>{f.status === 'enviada' ? 'Conferir' : 'Abrir'}</Link></td></tr>))}
      {!lista.length && <tr><td colSpan={7} className="soon">Nenhuma empresa nesta situação.</td></tr>}</tbody></table></div></main></>);
}
