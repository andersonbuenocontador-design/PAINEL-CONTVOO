'use client';
// Contvoo AI (assistente de classificação): um lançamento por vez, sugestão em destaque, confirmação em um clique ou tecla, pergunta da nota logo em
// seguida, progresso visível, metas pequenas e pausa sugerida. Cada resposta é salva na hora (o cliente pode parar quando quiser).
import { RoboContvoo } from './RoboContvoo';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { acaoClassificarLote, acaoConfirmarLinhas, acaoDefinirNota, acaoDefinirParticipante, acaoEditarLinha, acaoSemNota } from './conciliacao-actions';
import type { ContaPlano, Linha } from './ConciliacaoTabela';
import { Comprovantes } from './Comprovantes';
import { CampoParticipante, acharParticipante, type Participante } from './Participante';
import { AvisoIA, pendentesIA, useSugestoesIA } from './SugestoesIA';

const brl = (c: number) => (Math.abs(c) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
// categorias mais comuns, para os botões de escolha rápida (completam o que o cliente já usou no mês)
const COMUNS = { C: ['Recebimento de clientes', 'Venda de produtos', 'Prestação de serviços', 'Transferência recebida de conta própria', 'Dinheiro colocado pelo sócio', 'Outras entradas'], D: ['Compra de mercadorias para revenda', 'Materiais de uso e consumo', 'Combustível', 'Retirada de dinheiro pelo sócio', 'Dinheiro enviado para outra conta da empresa', 'Outras despesas da empresa'] };
const CONQUISTAS = [{ n: 5, t: 'Primeiros passos' }, { n: 20, t: 'Ritmo de organização' }];
type Etapa = 'categoria' | 'participante' | 'nota';
type Feito = { id: number; antes: Pick<Linha, 'conta_codigo' | 'conta_nome' | 'conta_grupo' | 'revisado' | 'nota_fiscal' | 'sem_nota'> };

export function ConciliacaoGuiada({ empresaId, participantes, linhas: inicial, plano, mes, onVerTabela, onEnviar, podeEnviar, primeiroBanco, ia = false, docs = 0 }: { empresaId: string; participantes: Participante[]; linhas: Linha[]; plano: ContaPlano[]; mes: string; onVerTabela: () => void; onEnviar?: React.ReactNode; podeEnviar: boolean; primeiroBanco?: string; ia?: boolean; docs?: number }) {
  const router = useRouter();
  const [linhas, setLinhas] = useState(inicial);
  useEffect(() => setLinhas(inicial), [inicial]);
  // Contvoo AI com o Claude: ao abrir, pede sugestão para o que o histórico e as regras não reconheceram (cada lançamento vai uma vez só)
  const iaS = useSugestoesIA(empresaId, mes);
  useEffect(() => { if (ia) void iaS.iniciar(pendentesIA(inicial) + docs); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const naoSei = plano.find((c) => c.nome === 'Não sei identificar');
  const precisaCategoria = (l: Linha) => !l.revisado || l.correcao_pedida;
  const precisaNota = (l: Linha) => !l.nota_fiscal && !l.sem_nota;
  // pagamento a fornecedor / recebimento de cliente: pergunta QUEM (cadastro com o botão "+")
  const exige = (codigo: number | null | undefined) => plano.find((c) => c.codigo === codigo)?.participante ?? null;
  const precisaPart = (l: Linha) => !!exige(l.conta_codigo) && !l.participante_id;
  const [lista, setLista] = useState(participantes); const nomes = useRef(new Map(participantes.map((p) => [p.id, p.nome])));
  // cadastros criados pela IA chegam pelo servidor: junta com os desta tela
  useEffect(() => { setLista((x) => [...participantes, ...x.filter((p) => !participantes.some((q) => q.id === p.id))]); for (const p of participantes) nomes.current.set(p.id, p.nome); }, [participantes]);
  const [trocandoPart, setTrocandoPart] = useState(false); const [trocandoNota, setTrocandoNota] = useState(false); const [notaTroca, setNotaTroca] = useState(''); const [iguaisPart, setIguaisPart] = useState<number[]>([]); const [escolhaPart, setEscolhaPart] = useState<string | null>(null);
  // fila inteligente (fixada ao abrir, para os cartões não pularem): correção pedida → sugestões fáceis → sem sugestão → só falta a nota
  const [fila] = useState(() => {
    // extrato recém-anexado (primeiroBanco) vem antes dos demais
    const peso = (l: Linha) => (l.correcao_pedida ? 0 : precisaCategoria(l) && l.conta_codigo != null ? 1 : precisaCategoria(l) ? 2 : 3) + (primeiroBanco && l.conta_bancaria_id !== primeiroBanco ? 10 : 0);
    return inicial.filter((l) => precisaCategoria(l) || precisaPart(l) || precisaNota(l)).sort((a, b) => peso(a) - peso(b) || a.data.localeCompare(b.data) || a.id - b.id).map((l) => l.id);
  });
  const [pos, setPos] = useState(0); const [etapa, setEtapa] = useState<Etapa>('categoria');
  const [escolhendo, setEscolhendo] = useState(false); const [nota, setNota] = useState('');
  const [erro, setErro] = useState<string | null>(null); const [salvando, setSalvando] = useState(false);
  const [feitosSessao, setFeitosSessao] = useState(0); const [aviso, setAviso] = useState<string | null>(null); const [pausa, setPausa] = useState(false);
  const historico = useRef<Feito[]>([]);
  const porId = useMemo(() => new Map(linhas.map((l) => [l.id, l])), [linhas]);
  const atual = fila[pos] != null ? porId.get(fila[pos]) : undefined;
  const total = linhas.length; const prontas = linhas.filter((l) => !precisaCategoria(l) && !precisaPart(l) && !precisaNota(l)).length;
  const classificadas = linhas.filter((l) => !precisaCategoria(l)).length;
  const pct = total ? Math.round((prontas / total) * 1000) / 10 : 100;

  useEffect(() => { if (atual) { setEtapa(precisaCategoria(atual) ? 'categoria' : precisaPart(atual) ? 'participante' : 'nota'); setIguaisPart([]); setNota(atual.nota_fiscal ?? ''); setEscolhendo(false); } }, [atual?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const atualiza = (id: number, d: Partial<Linha>) => setLinhas((ls) => ls.map((l) => (l.id === id ? { ...l, ...d } : l)));
  const salvar = async (fn: () => Promise<{ ok: boolean; erro?: string }>) => { setSalvando(true); const r = await fn(); setSalvando(false); if (!r.ok) { setErro(r.erro ?? 'Não foi possível salvar.'); return false; } setErro(null); return true; };
  const avancar = useCallback(() => {
    const n = feitosSessao + 1; setFeitosSessao(n);
    const faltam = linhas.filter((l) => precisaCategoria(l) || precisaPart(l) || precisaNota(l)).length - 1;
    if (n % 20 === 0 && faltam > 0) setPausa(true);
    else if (n % 5 === 0 && faltam > 0) setAviso(`Mais 5 movimentações concluídas. ${faltam > 0 ? `Faltam ${faltam}.` : ''}`);
    setPos((p) => p + 1);
  }, [feitosSessao, linhas]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!aviso) return; const t = setTimeout(() => setAviso(null), 3500); return () => clearTimeout(t); }, [aviso]);

  const guardar = (l: Linha) => historico.current.push({ id: l.id, antes: { conta_codigo: l.conta_codigo, conta_nome: l.conta_nome, conta_grupo: l.conta_grupo, revisado: l.revisado, nota_fiscal: l.nota_fiscal, sem_nota: l.sem_nota } });
  const depoisDaCategoria = (l: Linha, codigo: number | null, iguais: number[] = []) => {
    if (exige(codigo) && !l.participante_id) { setIguaisPart(iguais); setEtapa('participante'); }
    else if (precisaNota(l)) setEtapa('nota'); else avancar();
  };
  const salvarParticipante = async (id: string) => {
    if (!atual) return; const ids = [atual.id, ...iguaisPart.filter((i) => !porId.get(i)?.participante_id)];
    if (await salvar(() => acaoDefinirParticipante(ids, id))) {
      const nome = nomes.current.get(id) ?? null;
      for (const i of ids) atualiza(i, { participante_id: id, participante_nome: nome });
      if (ids.length > 1) setAviso(`${exige(atual.conta_codigo) === 'cliente' ? 'Cliente' : 'Fornecedor'} aplicado também a ${ids.length - 1} lançamento(s) iguais.`);
      if (precisaNota(atual)) setEtapa('nota'); else avancar();
    }
  };
  const confirmar = async () => {
    if (!atual || atual.conta_codigo == null) return;
    guardar(atual);
    if (await salvar(() => acaoConfirmarLinhas([atual.id]))) { atualiza(atual.id, { revisado: true, correcao_pedida: false, confianca: 'A' }); depoisDaCategoria(atual, atual.conta_codigo); }
  };
  const escolher = async (c: ContaPlano, iguais: number[] = []) => {
    if (!atual) return; guardar(atual);
    const ids = [atual.id, ...iguais];
    if (await salvar(() => acaoClassificarLote(ids, c.codigo))) {
      for (const id of ids) atualiza(id, { conta_codigo: c.codigo, conta_nome: c.nome, conta_grupo: c.grupo ?? null, revisado: true, correcao_pedida: false, confianca: 'A' });
      if (iguais.length) setAviso(`Categoria aplicada também a ${iguais.length} lançamento(s) iguais.`);
      setEscolhendo(false); depoisDaCategoria(atual, c.codigo, iguais);
    }
  };
  const salvarNota = async (semNota: boolean) => {
    if (!atual) return;
    const n = nota.trim(); if (!semNota && !n) { setErro('Digite o número da nota ou clique em "Sem nota".'); return; }
    guardar(atual);
    if (await salvar(() => (semNota ? acaoSemNota([atual.id]) : acaoEditarLinha(atual.id, { notaFiscal: n, semNota: false, complemento: atual.complemento ?? '', observacao: atual.observacao ?? '' })))) {
      atualiza(atual.id, { nota_fiscal: semNota ? null : n, sem_nota: semNota }); avancar();
    }
  };
  const pular = () => { setErro(null); setPos((p) => Math.min(p + 1, fila.length)); };
  const voltar = () => { setErro(null); setPos((p) => Math.max(0, p - 1)); };
  const terminar = () => router.refresh();

  // lançamentos iguais (mesma descrição normalizada e mesmo sentido) ainda sem categoria: oferece aplicar a todos de uma vez
  const iguais = atual ? linhas.filter((l) => l.id !== atual.id && l.chave && l.chave === atual.chave && (l.valor > 0) === (atual.valor > 0) && precisaCategoria(l)).map((l) => l.id) : [];
  const sentido: 'C' | 'D' = atual && atual.valor > 0 ? 'C' : 'D';
  const servem = plano.filter((c) => !c.tipo || c.tipo === 'CD' || c.tipo === 'T' || c.tipo === sentido);
  const usadas = [...new Map(linhas.filter((l) => l.revisado && l.conta_codigo != null && (l.valor > 0) === (sentido === 'C')).map((l) => [l.conta_codigo!, 1])).keys()];
  const rapidas = [...new Set([...usadas.map((c) => servem.find((p) => p.codigo === c)).filter(Boolean) as ContaPlano[], ...COMUNS[sentido].map((n) => servem.find((p) => p.nome === n)).filter(Boolean) as ContaPlano[]])]
    .filter((c) => c.codigo !== atual?.conta_codigo && c.codigo !== naoSei?.codigo).slice(0, 6);

  const tipoPart = atual ? exige(atual.conta_codigo) : null;
  // tipo do cliente/fornecedor ligado ao lançamento (mesmo quando a categoria não exige): entrada = cliente, saída = fornecedor
  const tipoLigado: 'cliente' | 'fornecedor' | null = atual ? (tipoPart ?? (atual.valor > 0 ? 'cliente' : 'fornecedor')) : null;
  const trocarNota = async (n: string | null) => {
    if (!atual) return; const v = n === null ? null : n.trim(); if (n !== null && !v) { setErro('Digite o número da nota.'); return; }
    if (await salvar(() => acaoDefinirNota(atual.id, v))) { atualiza(atual.id, { nota_fiscal: v, sem_nota: false, nota_ia: false, nota_origem: null }); setTrocandoNota(false); setNotaTroca(''); }
  };
  const trocarPart = async (id: string | null) => {
    if (!atual) return;
    if (await salvar(() => acaoDefinirParticipante([atual.id], id))) { atualiza(atual.id, { participante_id: id, participante_nome: id ? nomes.current.get(id) ?? null : null, participante_ia: false }); setTrocandoPart(false); }
  };
  const sugPart = atual && tipoPart ? acharParticipante(atual.descricao_original, lista, tipoPart) : undefined;
  useEffect(() => { setEscolhaPart(null); setTrocandoPart(false); setTrocandoNota(false); }, [atual?.id, etapa]);
  // atalhos de teclado
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!atual || pausa || salvando) return;
      const el = e.target as HTMLElement; const digitando = el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA';
      if (e.key === 'Enter' && etapa === 'nota' && el.tagName === 'INPUT') { e.preventDefault(); void salvarNota(false); return; }
      if (etapa === 'nota' && el.classList.contains('nota-input') && e.key.toLowerCase() === 's' && !nota.trim()) { e.preventDefault(); void salvarNota(true); return; }
      if (etapa === 'nota' && el.classList.contains('nota-input') && e.key === 'ArrowRight' && !nota.trim()) { e.preventDefault(); pular(); return; }
      if (digitando) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); voltar(); return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); pular(); return; }
      if (e.key === 'ArrowLeft') { e.preventDefault(); voltar(); return; }
      if (etapa === 'participante') { if (e.key === 'Enter' && (escolhaPart ?? sugPart?.id)) { e.preventDefault(); void salvarParticipante((escolhaPart ?? sugPart!.id)); } return; }
      if (etapa === 'categoria') {
        if (e.key === 'Enter' && atual.conta_codigo != null) { e.preventDefault(); void confirmar(); }
        else if (/^[1-6]$/.test(e.key) && rapidas[Number(e.key) - 1]) { e.preventDefault(); void escolher(rapidas[Number(e.key) - 1]); }
        else if (e.key.toLowerCase() === 'n' && naoSei) { e.preventDefault(); void escolher(naoSei); }
        else if (e.key.toLowerCase() === 'a') { e.preventDefault(); setEscolhendo(true); }
      } else if (e.key.toLowerCase() === 's') { e.preventDefault(); void salvarNota(true); }
    };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  });

  const conquistas = [...CONQUISTAS.filter((c) => feitosSessao >= c.n).map((c) => c.t), ...(pct >= 80 && pct < 100 ? ['Quase lá'] : []), ...(pct === 100 ? ['Mês organizado'] : [])];
  const nomeMes = new Date(`${mes}-15T12:00:00Z`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  return (<div className="guiada">
    <div className="guiada-topo">
      <div><span className="ai-marca"><span className="ai-robo" aria-hidden="true"><RoboContvoo size={30} id="rc-topo" /></span>Contvoo AI</span><h2>Vamos organizar as movimentações de {nomeMes}</h2>
        <p className="muted">{total} movimentações · {classificadas} com categoria · {prontas} prontas (categoria e nota) · faltam {total - prontas}</p></div>
      <button className="btn" onClick={onVerTabela}>Ver em tabela</button>
    </div>
    <div className="progresso" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Progresso da conciliação"><div style={{ width: `${pct}%` }} /></div>
    <div className="guiada-meta"><strong>{pct.toLocaleString('pt-BR')}% concluído</strong>{atual && <span className="muted">Próxima meta: mais {5 - (feitosSessao % 5)} movimentação(ões)</span>}
      {conquistas.map((c) => <span key={c} className="conquista">{c}</span>)}</div>
    <AvisoIA {...iaS} />
    {aviso && <div className="aviso info guiada-aviso" role="status">{aviso}</div>}
    {erro && <div className="aviso erro" role="alert">{erro}</div>}

    {pausa ? (<div className="cartao-guiado pausa">
      <h3>Você já organizou {feitosSessao} movimentações!</h3><p>Quer continuar agora ou fazer uma pausa? <strong>Seu progresso está salvo.</strong></p>
      <div className="linha-flex"><button className="btn pri" onClick={() => setPausa(false)} autoFocus>Continuar</button><button className="btn" onClick={terminar}>Pausar e voltar depois</button></div></div>)
    : !atual ? (<div className="cartao-guiado fim">
      <h3>{linhas.some((l) => precisaCategoria(l) || precisaNota(l)) ? 'Você passou por todos os lançamentos desta rodada.' : 'Tudo pronto. Todas as movimentações têm categoria e nota.'}</h3>
      {linhas.some((l) => precisaCategoria(l) || precisaNota(l)) ? <p>Alguns ficaram para depois. <button className="btn" onClick={() => { setPos(0); router.refresh(); }}>Recomeçar pelos que faltam</button></p>
        : podeEnviar ? <><p>Agora é só enviar ao escritório para a conferência.</p>{onEnviar}</> : null}</div>)
    : (<div className="cartao-guiado" key={atual.id}>
      <div className="guiada-contador">Movimentação {pos + 1} de {fila.length} · {atual.data.split('-').reverse().join('/')} · {atual.banco}
        {atual.correcao_pedida && <span className="tag-correcao">O escritório pediu correção: {atual.correcao_motivo}</span>}</div>
      <p className="guiada-frase">{atual.valor > 0 ? 'Você recebeu' : 'Você pagou'} <strong className={atual.valor > 0 ? 'val-ent' : 'val-sai'}>{brl(atual.valor)}</strong></p>
      <p className="guiada-desc">{atual.descricao_original}</p>

      {etapa === 'categoria' ? (<>
        {atual.conta_codigo != null && !escolhendo && (<div className="sugestao">
          <span className="ai-robo sugestao-robo" aria-hidden="true"><RoboContvoo size={40} id="rc-sug" /></span>
          <div><span className="muted">{atual.revisado ? 'Categoria escolhida' : atual.origem === 'ia' ? 'Sugestão do Contvoo AI (inteligência artificial)' : 'Sugestão do Contvoo AI'}</span><strong>{atual.conta_nome}</strong>{atual.conta_grupo && <span className="muted">{atual.conta_grupo}</span>}
            {!atual.revisado && atual.motivo && <span className="muted motivo">{atual.motivo}</span>}
            {atual.nota_fiscal && atual.nota_ia && !atual.revisado && <span className="muted motivo">Nota fiscal: <strong>{atual.nota_fiscal}</strong> (sugestão do Contvoo AI, de {atual.nota_origem ?? 'um documento enviado'})
              <button type="button" className="btn link" onClick={() => setTrocandoNota((v) => !v)}>trocar</button><button type="button" className="btn link" disabled={salvando} onClick={() => void trocarNota(null)}>tirar</button></span>}
            {atual.participante_id && atual.participante_nome && tipoLigado && <span className="muted motivo">{tipoLigado === 'cliente' ? 'Cliente' : 'Fornecedor'}: <strong>{atual.participante_nome}</strong>{atual.participante_ia && !atual.revisado ? ' (sugestão do Contvoo AI)' : ''}
              <button type="button" className="btn link" onClick={() => setTrocandoPart((v) => !v)}>trocar</button><button type="button" className="btn link" disabled={salvando} onClick={() => void trocarPart(null)}>tirar</button></span>}</div>
          <div className="linha-flex"><button className="btn pri grande" disabled={salvando} onClick={() => void confirmar()} autoFocus>Confirmar <kbd>Enter</kbd></button>
            <button className="btn" onClick={() => setEscolhendo(true)}>Alterar <kbd>A</kbd></button></div></div>)}
        {trocandoNota && <div className="linha-flex"><input type="text" className="nota-input" value={notaTroca} maxLength={60} placeholder="Número da nota certo" onChange={(e) => setNotaTroca(e.target.value)} autoFocus style={{ maxWidth: 240 }} /><button type="button" className="btn pri" disabled={salvando} onClick={() => void trocarNota(notaTroca)}>Salvar nota</button></div>}
        {trocandoPart && tipoLigado && <CampoParticipante key={`troca-${atual.id}`} empresaId={empresaId} tipo={tipoLigado} lista={lista} valor={null} descricao={atual.descricao_original}
          onCriado={(p) => { nomes.current.set(p.id, p.nome); setLista((x) => [...x, p]); }} onEscolher={(id) => { if (id) void trocarPart(id); }} />}
        {(atual.conta_codigo == null || escolhendo) && <p className="guiada-pergunta">{atual.valor > 0 ? 'De onde veio esse dinheiro?' : 'O que foi esse pagamento?'}</p>}
        <div className="rapidas">{rapidas.map((c, i) => <button key={c.codigo} className="btn rapida" disabled={salvando} onClick={() => void escolher(c)} title={c.descricao ?? undefined}><kbd>{i + 1}</kbd> {c.nome}</button>)}
          {naoSei && <button className="btn rapida nao-sei" disabled={salvando} onClick={() => void escolher(naoSei)} title="O escritório vai revisar este lançamento"><kbd>N</kbd> Não sei identificar</button>}</div>
        <label className="campo outra">Outra categoria
          <select value="" onChange={(e) => { const c = servem.find((p) => String(p.codigo) === e.target.value); if (c) void escolher(c); }}>
            <option value="">Procurar na lista completa…</option>
            {[...new Map(servem.map((c) => [c.grupo ?? 'Plano do escritório', 1])).keys()].map((g) => <optgroup key={g} label={g}>{servem.filter((c) => (c.grupo ?? 'Plano do escritório') === g).map((c) => <option key={c.codigo} value={c.codigo}>{c.nome}</option>)}</optgroup>)}
          </select></label>
        {iguais.length > 0 && atual.conta_codigo != null && <p><button className="btn" disabled={salvando} onClick={() => void escolher(servem.find((c) => c.codigo === atual.conta_codigo) ?? { codigo: atual.conta_codigo!, nome: atual.conta_nome ?? '', classificacao: '' }, iguais)}>Confirmar este e mais {iguais.length} lançamento(s) iguais</button></p>}
      </>) : etapa === 'participante' && tipoPart ? (<div className="nota-passo part-passo">
        <p className="guiada-pergunta">{atual.conta_nome}. <span>{tipoPart === 'cliente' ? 'Quem é o cliente que pagou?' : 'Quem é o fornecedor que recebeu?'}</span></p>
        {sugPart && !escolhaPart && <div className="linha-flex"><span>Parece ser <strong>{sugPart.nome}</strong>.</span>
          <button className="btn pri" disabled={salvando} onClick={() => void salvarParticipante(sugPart.id)} autoFocus>Confirmar <kbd>Enter</kbd></button></div>}
        <CampoParticipante key={atual.id} empresaId={empresaId} tipo={tipoPart} lista={lista} valor={escolhaPart} descricao={atual.descricao_original} abrirNovo={!sugPart}
          onCriado={(p) => { nomes.current.set(p.id, p.nome); setLista((x) => [...x, p]); }} onEscolher={(id) => { setEscolhaPart(id); if (id) void salvarParticipante(id); }} />
        {iguaisPart.length > 0 && <p className="muted" style={{ margin: 0, fontSize: 13 }}>Vale também para os {iguaisPart.length} lançamento(s) iguais que você acabou de classificar.</p>}
        <div className="linha-flex"><button className="btn link" onClick={() => { if (precisaNota(atual)) setEtapa('nota'); else pular(); }}>Responder depois <kbd>→</kbd></button></div>
      </div>) : (<div className="nota-passo">
        <p className="guiada-pergunta">{atual.conta_nome}. <span>Esse lançamento tem nota fiscal?</span></p>
        <div className="linha-flex"><input type="text" className="nota-input" value={nota} maxLength={60} placeholder="Número da nota (ex.: 1234)" onChange={(e) => setNota(e.target.value)} autoFocus style={{ maxWidth: 260 }} />
          <button className="btn pri" disabled={salvando} onClick={() => void salvarNota(false)}>Salvar número <kbd>Enter</kbd></button>
          <button className="btn" disabled={salvando} onClick={() => void salvarNota(true)}>Sem nota <kbd>S</kbd></button>
          <button className="btn link" onClick={pular}>Responder depois <kbd>→</kbd></button></div>
        <Comprovantes key={atual.id} movimentacaoId={atual.id} inicial={atual.comprovantes ?? []} editavel /></div>)}

      <div className="guiada-rodape"><button className="btn link" onClick={voltar} disabled={pos === 0}>← Anterior <kbd>Ctrl+Z</kbd></button><span className="muted">Salvo automaticamente a cada resposta</span><button className="btn link" onClick={pular}>Pular <kbd>→</kbd></button></div>
    </div>)}
  </div>);
}
