import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const enviados: { numero: string; texto: string }[] = [];
vi.mock('../src/lib/services/digisac', () => ({
  digisacPronto: async () => true,
  enviarWhatsappDigisac: async (numero: string, t: string | ((n: string) => string)) => {
    if (numero.endsWith('0000')) throw new Error('número recusado');
    enviados.push({ numero, texto: typeof t === 'function' ? t('Maria Souza Lima') : t });
  },
}));
import { getPool, query } from '../src/lib/db';
import { limparMemoriaGclick, salvarAcessoGclick } from '../src/lib/services/gclick';
import { CODIGO_SONDA, codigoDe, enviarPorGclick, enviarPorWhatsapp, executarAgenda, interpretarSonda, lerAgenda, lerConfigSolicitacao, lerSonda, previaSolicitacao, proximoEnvio, salvarAgenda, salvarConfigSolicitacao, sondarBaixaV2 } from '../src/lib/services/gclick-solicitacao';
import type { Actor } from '../src/lib/errors';

let admin: Actor; let posts: Record<string, string>[]; let estado: Record<string, { c?: string; e?: string }>; let ignorarN = false;
const COM_EMAIL = new Set(['4.1', '4.4', '4.5']);
const resp = (status: number, corpo: unknown) => new Response(typeof corpo === 'string' ? corpo : JSON.stringify(corpo), { status });
const NOME = 'Solicitação de Documentos Contábeis';
const TAREFAS = [
  { id: '4.1', nome: NOME, status: 'A', clienteId: 1, clienteInscricao: '11222333000181', dataCompetencia: '2026-11-01', dataVencimento: '2026-12-10' },
  { id: '4.2', nome: NOME, status: 'A', clienteId: 2, clienteInscricao: '45723174000110', dataCompetencia: '2026-11-01', dataVencimento: '2026-12-10' },
  { id: '4.3', nome: NOME, status: 'A', clienteId: 3, clienteInscricao: '11444777000161', dataCompetencia: '2026-11-01', dataVencimento: '2026-12-10' },
  { id: '4.4', nome: NOME, status: 'A', clienteId: 4, clienteInscricao: '12345678000195', dataCompetencia: '2026-11-01', dataVencimento: '2026-12-10' },
  { id: '4.5', nome: NOME, status: 'C', clienteId: 5, clienteInscricao: '98765432000198', dataCompetencia: '2026-11-01', dataVencimento: '2026-12-10' },
  { id: '4.6', nome: 'Relação de Documentos para Tomador', status: 'A', clienteId: 1, dataCompetencia: '2026-11-01' }, // filtro de nome do G-Click é parcial
  { id: '4.7', nome: NOME, status: 'A', clienteId: 6, clienteInscricao: '11222333000262', dataCompetencia: '2026-11-01', dataVencimento: '2026-12-10' },
];
const CLIENTES = [
  { id: 1, nome: 'PADARIA A LTDA', apelido: 'Padaria A', emails: [{ email: 'a@padaria.com' }], telefones: [] },
  { id: 2, nome: 'OFICINA B LTDA', apelido: 'Oficina B', emails: [{ email: '' }], telefones: [{ numero: '(51) 98888-1111' }] },
  { id: 3, nome: 'LOJA C LTDA', apelido: 'Loja C', emails: [], telefones: [{ numero: '(51) 3333-4444' }] },
  { id: 4, nome: 'MERCADO D LTDA', apelido: 'Mercado D', emails: [{ email: 'd@mercado.com' }, { email: 'x@y.com' }], telefones: [] },
  { id: 5, nome: 'E LTDA', apelido: 'E', emails: [{ email: 'e@e.com' }], telefones: [] },
  { id: 6, nome: 'BAR F LTDA', apelido: 'Bar F', emails: null, telefones: [{ numero: '51 97777-0000' }] },
];
beforeEach(async () => {
  limparMemoriaGclick();
  for (const t of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria DISABLE TRIGGER auditoria_${t}`);
  await query('TRUNCATE gclick_envios, configuracoes, usuario_empresas, empresas, usuarios, auditoria CASCADE');
  for (const t of ['no_update', 'no_truncate']) await query(`ALTER TABLE auditoria ENABLE TRIGGER auditoria_${t}`);
  admin = { id: (await query(`INSERT INTO usuarios(nome,email,senha_hash,papel) VALUES ('Admin','admin@x.com','x','admin') RETURNING id`)).rows[0].id, papel: 'admin' };
  posts = []; estado = { '4.4': { c: 'S', e: 'S' } }; ignorarN = false; enviados.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/oauth/token')) return resp(200, { access_token: 'tk' });
    if (url.includes('/clientes')) return resp(200, { content: url.includes('page=0') ? CLIENTES : [], last: true });
    if (url.includes('/tarefas?')) { const q = new URL(url).searchParams; expect(q.get('dataCompetenciaInicio')).toBe('2026-11-01'); expect(q.get('dataCompetenciaFim')).toBe('2026-11-30'); return resp(200, { content: TAREFAS, last: true }); }
    const m = url.match(/\/tarefas\/([\d.]+)\/atividades$/);
    if (m) { const st = estado[m[1]] ?? {}; const a = (id: string, nome: string, ordem: string, tipo: string, v?: string) => ({ id, nome, ordem, tipo, respondida: !!v, resposta: v ? { nome: v } : null });
      return resp(200, [a(`${m[1]}8`, 'Enviar para o cliente', '2', 'E', st.e), a(`${m[1]}9`, NOME, '1', 'C', st.c)]); }
    if (url.endsWith('/atividades/resposta')) {
      const f = Object.fromEntries((init!.body as FormData).entries()) as Record<string, string>; posts.push(f);
      const tarefa = f.idAtividade.slice(0, -1); const st = (estado[tarefa] ??= {});
      if (f.idAtividade.endsWith('9')) { st.c = 'S'; if (COM_EMAIL.has(tarefa) && !st.e) st.e = 'S'; } // ✔ no checklist: o G-Click manda o e-mail sozinho
      else st.e = f.resposta === 'N' && !ignorarN ? 'N' : 'S';
      return resp(200, '{"status":"sucesso"}');
    }
    return resp(404, {});
  }));
  await salvarAcessoGclick(admin, { clientId: 'cid', segredo: 's' });
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => getPool().end());

describe('G-Click: solicitação de documentos', () => {
  it('prévia separa quem tem e-mail, quem vai por WhatsApp e quem não tem contato (só leitura)', async () => {
    const p = await previaSolicitacao(admin, '2026-11');
    expect(p).toMatchObject({ total: 6, concluidas: 1, mes: 'novembro/2026' });
    expect(p.porEmail.map((x) => [x.empresa, x.emails])).toEqual([['Mercado D', 2], ['Padaria A', 1]]);
    expect(p.porWhatsapp.map((x) => [x.empresa, x.celular])).toEqual([['Bar F', '5551977770000'], ['Oficina B', '5551988881111']]);
    expect(p.semContato.map((x) => x.empresa)).toEqual(['Loja C']);
    expect(posts).toEqual([]); expect(enviados).toEqual([]);
  });
  it('e-mail: sem código do sistema o pedido sai sem o campo; G-Click com erro 500 vira aviso claro', async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>; const orig = f.getMockImplementation()!;
    f.mockImplementation(async (url: string, init?: RequestInit) => url.endsWith('/atividades/resposta') ? (posts.push(Object.fromEntries((init!.body as FormData).entries()) as Record<string, string>), resp(500, '{"error":"Internal Server Error"}')) : orig(url, init));
    const r = await enviarPorGclick(admin, { competencia: '2026-11', teste: false });
    expect(r).toMatchObject({ enviados: 1, erros: 1 }); expect(r.primeiroErro).toMatch(/não aceitou o ✔\/X pela API \(erro 500\).*suporte do G-Click.*à mão/);
    expect(posts).toEqual([{ idAtividade: '4.19', competencia: '202611', inscricao: '11222333000181', usuario: 'gclickbot' }]);
    f.mockImplementation(orig); posts.length = 0;
    expect(await enviarPorGclick(admin, { competencia: '2026-11', teste: false })).toMatchObject({ enviados: 1, erros: 0 }); // o erro pode ser tentado de novo
    expect(posts[0]).not.toHaveProperty('sistema');
  });
  it('e-mail: G-Click recusando a API 3 vezes seguidas para o lote, guarda o código de rastreio e deixa o resto para o próximo clique', async () => {
    const extras = Array.from({ length: 8 }, (_, i) => ({ t: { id: `9.${i}`, nome: NOME, status: 'A', clienteId: 100 + i, clienteInscricao: `1122233300${String(i).padStart(4, '0')}`, dataCompetencia: '2026-11-01', dataVencimento: '2026-12-10' },
      c: { id: 100 + i, nome: `CLIENTE ${i} LTDA`, apelido: `Cliente ${i}`, emails: [{ email: `c${i}@x.com` }], telefones: [] } }));
    TAREFAS.push(...extras.map((x) => x.t)); CLIENTES.push(...extras.map((x) => x.c));
    try {
      const f = fetch as unknown as ReturnType<typeof vi.fn>; const orig = f.getMockImplementation()!;
      f.mockImplementation(async (url: string, init?: RequestInit) => url.endsWith('/atividades/resposta') ? (posts.push({}), resp(500, '{"traceId":"abc123def","error":"Internal Server Error"}')) : orig(url, init));
      const r = await enviarPorGclick(admin, { competencia: '2026-11', teste: false });
      // 9 abertas com e-mail + Mercado D (já com ✔): lotes de 4 → o 1º lote (4 tarefas) roda, depois para
      expect(r.parouPor).toMatch(/erro 500, código de rastreio abc123def/);
      expect(r.primeiroErro).toMatch(/código de rastreio abc123def/);
      expect(r.naoTentadas).toBeGreaterThan(0); expect(r.erros + r.enviados + r.naoTentadas!).toBe(10);
      expect(posts.length).toBeLessThanOrEqual(4);
      f.mockImplementation(orig); posts.length = 0;
      const r2 = await enviarPorGclick(admin, { competencia: '2026-11', teste: false }); // com o G-Click de volta, as erradas e as não tentadas vão
      expect(r2).toMatchObject({ erros: 0, naoTentadas: 0, parouPor: null }); expect(r.enviados + r2.enviados).toBe(10);
    } finally { TAREFAS.splice(-8); CLIENTES.splice(-8); }
  });
  it('WhatsApp: com o G-Click recusando a API, as mensagens saem mesmo assim e a marcação fica para depois', async () => {
    const f = fetch as unknown as ReturnType<typeof vi.fn>; const orig = f.getMockImplementation()!;
    f.mockImplementation(async (url: string, init?: RequestInit) => url.endsWith('/atividades/resposta') ? resp(500, '{"traceId":"t1"}') : orig(url, init));
    const r = await enviarPorWhatsapp(admin, { competencia: '2026-11', teste: false });
    expect(r).toMatchObject({ enviados: 1, marcados: 0 }); expect(enviados).toHaveLength(1);
    f.mockImplementation(orig);
    const r2 = await enviarPorWhatsapp(admin, { competencia: '2026-11', teste: false });
    expect(r2).toMatchObject({ enviados: 0, marcados: 1 }); expect(enviados).toHaveLength(1); // não manda o WhatsApp de novo
  });
  it('integração Baixa Atividade (Plug N Play): v2 com ID do Sistema e apelido; REALIZAR = ✔, IMPEDIR com obs = X; 409 conta como feito', async () => {
    await salvarConfigSolicitacao(admin, { sistema: 'SIS7', usuario: 'gclickbot', tarefa: NOME, mensagem: '', codigoCheck: 'CHK', codigoEnvio: 'ENV' });
    const v2: Record<string, string>[] = [];
    const f = fetch as unknown as ReturnType<typeof vi.fn>; const orig = f.getMockImplementation()!;
    f.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/v2/atividades/resposta')) {
        const b = Object.fromEntries((init!.body as FormData).entries()) as Record<string, string>; v2.push(b);
        if (b.sistema !== 'SIS7') return resp(400, { mensagem: 'Sistema não encontrado' });
        const tarefa = TAREFAS.find((x) => x.clienteInscricao === b.inscricao)!.id; const st = (estado[tarefa] ??= {});
        if (b.idAtividade === 'CHK') { if (st.c) return resp(409, { mensagem: 'Atividade já foi realizada anteriormente. A tentativa foi registrada.' }); st.c = 'S'; if (COM_EMAIL.has(tarefa) && !st.e) st.e = 'S'; }
        else if (b.idAtividade === 'ENV') st.e = b.status === 'IMPEDIR' ? 'Impedida' : 'S';
        else return resp(404, { mensagem: 'Não foi encontrada nenhuma atividade para processar' });
        return resp(201, { mensagem: 'Atividade processada com sucesso' });
      }
      return orig(url, init);
    });
    const r = await enviarPorGclick(admin, { competencia: '2026-11', teste: false });
    expect(r).toMatchObject({ enviados: 2, erros: 0 });
    const base = { idAtividade: 'CHK', competencia: '202611', usuario: 'gclickbot', status: 'REALIZAR', sistema: 'SIS7' };
    expect([...v2].sort((a, b) => a.inscricao.localeCompare(b.inscricao))).toEqual([{ inscricao: '11222333000181', ...base }, { inscricao: '12345678000195', ...base }]);
    const p = await previaSolicitacao(admin, '2026-11');
    expect(Object.fromEntries(p.porEmail.map((x) => [x.empresa, x.envio?.detalhe ?? null]))).toEqual({ 'Mercado D': 'já estava realizada no G-Click', 'Padaria A': null });
    v2.length = 0;
    const w = await enviarPorWhatsapp(admin, { competencia: '2026-11', teste: false });
    expect(w).toMatchObject({ enviados: 1, marcados: 1 });
    expect(v2.map((x) => [x.idAtividade, x.status, x.obs])).toEqual([['ENV', 'IMPEDIR', 'Empresa não tem e-mail cadastrado'], ['CHK', 'REALIZAR', undefined]]);
    expect(posts).toEqual([]); // a API antiga (de parceiros) não foi usada
    // apelido errado: erro claro
    await salvarConfigSolicitacao(admin, { sistema: 'SIS7', usuario: 'gclickbot', tarefa: NOME, mensagem: '', codigoCheck: 'ERRADO', codigoEnvio: 'ENV' });
    await query(`DELETE FROM gclick_envios`); estado = {};
    expect((await enviarPorGclick(admin, { competencia: '2026-11', teste: true })).primeiroErro).toMatch(/nenhuma atividade com o código "ERRADO"/);
    // ID do Sistema errado: o G-Click recusa e o lote para
    await salvarConfigSolicitacao(admin, { sistema: 'OUTRO', usuario: 'gclickbot', tarefa: NOME, mensagem: '', codigoCheck: 'CHK', codigoEnvio: '' });
    await query(`DELETE FROM gclick_envios`);
    expect((await enviarPorGclick(admin, { competencia: '2026-11', teste: false })).primeiroErro).toMatch(/recusou o "ID do Sistema" "OUTRO"/);
  });
  it('integração: se o usuário configurado não estiver ligado à integração, tenta de novo com gclickbot', async () => {
    await salvarConfigSolicitacao(admin, { sistema: '98', usuario: 'G-Click-bot', tarefa: NOME, mensagem: '', codigoCheck: 'CHK', codigoEnvio: '' });
    const v2: Record<string, string>[] = [];
    const f = fetch as unknown as ReturnType<typeof vi.fn>; const orig = f.getMockImplementation()!;
    f.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!url.endsWith('/v2/atividades/resposta')) return orig(url, init);
      const b = Object.fromEntries((init!.body as FormData).entries()) as Record<string, string>; v2.push(b);
      if (b.usuario !== 'gclickbot') return resp(400, { mensagem: `Não foi encontrado um usuário gclick associado ao usuário:  ${b.usuario} no sistema código :98` });
      return resp(201, { mensagem: 'Atividade processada com sucesso' });
    });
    const r = await enviarPorGclick(admin, { competencia: '2026-11', teste: true });
    expect(r).toMatchObject({ enviados: 1, erros: 0 });
    expect(v2.map((x) => x.usuario)).toEqual(['G-Click-bot', 'gclickbot']);
    // se nem o gclickbot estiver ligado, para e explica
    f.mockImplementation(async (url: string, init?: RequestInit) => url.endsWith('/v2/atividades/resposta') ? resp(400, { mensagem: 'Não foi encontrado um usuário gclick associado ao usuário:  gclickbot no sistema código :98' }) : orig(url, init));
    await query(`DELETE FROM gclick_envios`);
    const r2 = await enviarPorGclick(admin, { competencia: '2026-11', teste: false });
    expect(r2.primeiroErro).toMatch(/não achou o usuário ligado à integração.*Use "gclickbot"/); expect(r2.primeiroErro).not.toMatch(/recusou o "ID do Sistema"/);
  });
  it('integração: aceita o código colado como o G-Click mostra ("SOLDOC - Descrição") e guarda só o código', async () => {
    expect(codigoDe('SOLDOC - Solicitação de Documentos Contábeis')).toBe('SOLDOC');
    expect(codigoDe('  ICMS-DARE-SC-2496 - DARE-SC 2496 - ICMS Crédito Presumido ')).toBe('ICMS-DARE-SC-2496');
    expect(codigoDe('Guia_Sefaz_PA_ICMS')).toBe('Guia_Sefaz_PA_ICMS'); expect(codigoDe('')).toBe('');
    await salvarConfigSolicitacao(admin, { sistema: '98', usuario: 'gclickbot', tarefa: NOME, mensagem: '', codigoCheck: 'SOLDOC - Solicitação de Documentos Contábeis', codigoEnvio: '' });
    expect(await lerConfigSolicitacao()).toMatchObject({ codigoCheck: 'SOLDOC', codigoEnvio: '' });
    await expect(salvarConfigSolicitacao(admin, { sistema: '98', usuario: 'gclickbot', tarefa: NOME, mensagem: '', codigoCheck: 'SOL DOC', codigoEnvio: '' })).rejects.toThrow(/só o código/);
  });
  it('integração: tarefas sem a atividade (obrigação ainda sem a atividade da integração) param o lote em 6, e voltam para o fim da fila', async () => {
    const extras = Array.from({ length: 8 }, (_, i) => ({ t: { id: `8.${i}`, nome: NOME, status: 'A', clienteId: 200 + i, clienteInscricao: `5522233300${String(i).padStart(4, '0')}`, dataCompetencia: '2026-11-01', dataVencimento: '2026-12-10' },
      c: { id: 200 + i, nome: `EMPRESA ${i} LTDA`, apelido: `Empresa ${i}`, emails: [{ email: `e${i}@x.com` }], telefones: [] } }));
    TAREFAS.push(...extras.map((x) => x.t)); CLIENTES.push(...extras.map((x) => x.c));
    try {
      await salvarConfigSolicitacao(admin, { sistema: '98', usuario: 'gclickbot', tarefa: NOME, mensagem: '', codigoCheck: 'SOLDOC', codigoEnvio: '' });
      const vistos: string[] = []; let ok = new Set<string>();
      const f = fetch as unknown as ReturnType<typeof vi.fn>; const orig = f.getMockImplementation()!;
      f.mockImplementation(async (url: string, init?: RequestInit) => {
        if (!url.endsWith('/v2/atividades/resposta')) return orig(url, init);
        const b = Object.fromEntries((init!.body as FormData).entries()) as Record<string, string>; vistos.push(b.inscricao);
        return ok.has(b.inscricao) ? resp(201, {}) : resp(404, { mensagem: 'Não foi encontrada nenhuma atividade para processar' });
      });
      // 10 tarefas com e-mail (Empresa 0–7, Mercado D, Padaria A), nenhuma tem a atividade: para em 6–8 chamadas
      const r = await enviarPorGclick(admin, { competencia: '2026-11', teste: false });
      expect(r.parouPor).toMatch(/nenhuma atividade com o código "SOLDOC"/); expect(r.naoTentadas).toBeGreaterThan(0);
      expect(vistos.length).toBeGreaterThanOrEqual(6); expect(vistos.length).toBeLessThanOrEqual(8); expect(r.erros + r.naoTentadas!).toBe(10);
      // próximo clique: as que nunca foram tentadas vão primeiro; com uma dando certo, o lote não para mais
      const tentadasAntes = new Set(vistos); vistos.length = 0; ok = new Set(['11222333000181']); // Padaria A
      const r2 = await enviarPorGclick(admin, { competencia: '2026-11', teste: false });
      const todas = [...extras.map((x) => x.t.clienteInscricao), '12345678000195', '11222333000181'];
      const nuncaTentadas = todas.filter((x) => !tentadasAntes.has(x)); expect(nuncaTentadas.length).toBeGreaterThan(0);
      expect(nuncaTentadas.every((x) => vistos.slice(0, 4).includes(x))).toBe(true); // as nunca tentadas saem no 1º lote (de 4)
      expect(r2).toMatchObject({ enviados: 1, parouPor: null }); expect(vistos).toHaveLength(10);
    } finally { TAREFAS.splice(-8); CLIENTES.splice(-8); }
  });
  it('integração: sem ID do Sistema avisa antes de chamar o G-Click; cliente sem e-mail sem apelido do X fica para marcar à mão', async () => {
    await salvarConfigSolicitacao(admin, { sistema: '', usuario: 'gclickbot', tarefa: NOME, mensagem: '', codigoCheck: 'CHK', codigoEnvio: '' });
    const chamadas: string[] = [];
    const f = fetch as unknown as ReturnType<typeof vi.fn>; const orig = f.getMockImplementation()!;
    f.mockImplementation(async (url: string, init?: RequestInit) => { if (url.includes('atividades/resposta')) { chamadas.push(url); return resp(201, {}); } return orig(url, init); });
    const r = await enviarPorGclick(admin, { competencia: '2026-11', teste: false });
    expect(r.erros).toBe(2); expect(r.primeiroErro).toMatch(/Falta o "ID do Sistema"/); expect(chamadas).toEqual([]);
    await salvarConfigSolicitacao(admin, { sistema: 'SIS7', usuario: 'gclickbot', tarefa: NOME, mensagem: '', codigoCheck: 'CHK', codigoEnvio: '' });
    const w = await enviarPorWhatsapp(admin, { competencia: '2026-11', teste: false });
    expect(w).toMatchObject({ enviados: 1, marcados: 0, erros: 2 });
    const reg = (await query(`SELECT status, detalhe FROM gclick_envios WHERE tarefa_id='4.2' AND canal='gclick'`)).rows[0];
    expect(reg).toMatchObject({ status: 'erro', detalhe: expect.stringMatching(/^Cliente sem e-mail: a integração não marca o X/) });
    expect(chamadas).toEqual([]); // não deu o ✔ (daria erro no e-mail do G-Click)
    expect(enviados).toHaveLength(1); // o WhatsApp saiu
  });
  it('teste da integração: apelido inexistente com o ID do Sistema, usuário configurado e gclickbot; nada é marcado', async () => {
    await salvarConfigSolicitacao(admin, { sistema: '', usuario: 'G-Click-bot', tarefa: NOME, mensagem: '' });
    await expect(sondarBaixaV2(admin, '2026-11')).rejects.toThrow(/Informe o "ID do Sistema"/);
    const chamadas: Record<string, string>[] = [];
    const f = fetch as unknown as ReturnType<typeof vi.fn>; const orig = f.getMockImplementation()!;
    f.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/atividades/resposta')) {
        const b = Object.fromEntries((init!.body as FormData).entries()) as Record<string, string>; chamadas.push({ api: url.includes('/v2/') ? 'v2' : 'v1', ...b });
        if (!url.includes('/v2/')) return resp(500, '{"traceId":"t9","error":"Internal Server Error"}');
        return b.usuario === 'gclickbot' ? resp(404, { mensagem: 'Não foi encontrada nenhuma atividade para processar' }) : resp(400, { mensagem: `Não foi encontrado um usuário gclick associado ao usuário:  ${b.usuario} no sistema código :${b.sistema}` });
      }
      return orig(url, init);
    });
    const r = await sondarBaixaV2(admin, '2026-11', new Date('2026-12-01T13:00:00Z'), ' 245 ');
    const base = { api: 'v2', inscricao: '11222333000181', competencia: '202611', sistema: '245', idAtividade: CODIGO_SONDA, status: 'REALIZAR' };
    expect(chamadas).toEqual([{ ...base, usuario: 'G-Click-bot' }, { ...base, usuario: 'gclickbot' },
      { api: 'v1', inscricao: '11222333000181', competencia: '202611', sistema: '245', idAtividade: '0.0', usuario: 'gclickbot' }]);
    expect(r.liberada).toBe(true);
    expect(r.tentativas.map((x) => [x.api, x.liberada])).toEqual([['v2', true], ['v2', true], ['v1', null]]);
    expect(r.conclusao).toMatch(/API antiga \(checklist atual\).*não prova nada/);
    expect(r.conclusao).toMatch(/^O G-Click aceitou o ID do Sistema/); expect(r.conclusao).toMatch(/usuário "G-Click-bot" não está ligado à integração.*Use "gclickbot"/);
    expect(await lerSonda()).toMatchObject({ liberada: true, tarefa: '4.1', competencia: '2026-11' });
    expect(posts).toEqual([]); // nada foi marcado
    // usa o ID da configuração quando o campo do teste vem vazio
    await salvarConfigSolicitacao(admin, { sistema: '999', usuario: 'gclickbot', tarefa: NOME, mensagem: '' });
    chamadas.length = 0; await sondarBaixaV2(admin, '2026-11');
    expect(chamadas.map((x) => [x.api, x.sistema, x.usuario])).toEqual([['v2', '999', 'gclickbot'], ['v1', '999', 'gclickbot']]);
    f.mockImplementation(async (url: string, init?: RequestInit) => url.endsWith('/atividades/resposta') ? resp(400, '{"mensagem":"Sistema não encontrado"}') : orig(url, init));
    expect(await sondarBaixaV2(admin, '2026-11')).toMatchObject({ liberada: false, conclusao: expect.stringMatching(/^O G-Click recusou/) });
    await expect(sondarBaixaV2({ id: admin.id, papel: 'cliente' }, '2026-11', new Date(), '1')).rejects.toMatchObject({ code: 'proibido' });
  });
  it('teste da integração: interpretação das respostas', () => {
    const notBlank = '[{"mensagemDesenvolvedor":"Field error in object \'responderAtividadeRequest\' on field \'sistema\': rejected value [null]; codes [NotBlank.responderAtividadeRequest.sistema,NotBlank.sistema]; default message [must not be blank]","mensagemUsuario":"must not be blank"}]';
    expect(interpretarSonda(400, notBlank, 'x')).toEqual({ liberada: false, conclusao: 'exige o "ID do Sistema" (veio vazio).' });
    expect(interpretarSonda(403, '{"mensagem":"Sistema não autorizado"}', 'x').liberada).toBe(false);
    expect(interpretarSonda(400, '{"mensagem":"Sistema inválido"}', 'x').liberada).toBe(false);
    expect(interpretarSonda(401, '', 'x').liberada).toBe(false);
    expect(interpretarSonda(500, '{"traceId":"ab1"}', 'x')).toEqual({ liberada: false, conclusao: 'erro interno 500 (código de rastreio ab1).' });
    expect(interpretarSonda(404, '{"mensagem":"Não foi encontrado nenhum cliente com o CNPJ informado"}', 'x').liberada).toBe(true);
    expect(interpretarSonda(404, '{"mensagem":"Não foi encontrada nenhuma atividade para processar"}', 'x').liberada).toBe(true);
    expect(interpretarSonda(418, 'bule', 'x').liberada).toBeNull();
    // resposta real do G-Click (01/12/2026): fala de "sistema", mas o problema é o usuário
    const real = interpretarSonda(400, '{"mensagem":"Não foi encontrado um usuário gclick associado ao usuário:  G-Click-bot no sistema código :98"}', 'G-Click-bot');
    expect(real.liberada).toBe(true); expect(real.conclusao).toMatch(/^passou da chave e do ID do Sistema, mas o usuário "G-Click-bot" não está ligado/);
  });
  it('e-mail: dá o ✔ com os campos certos; pula quem já tem ✔; não repete no 2º clique', async () => {
    await salvarConfigSolicitacao(admin, { sistema: 'SIS9', usuario: '', tarefa: NOME, mensagem: '' });
    expect(await enviarPorGclick(admin, { competencia: '2026-11', teste: true })).toMatchObject({ enviados: 1, erros: 0 });
    // Mercado D (4.4) vem primeiro e já tinha ✔: registrado sem POST
    expect(posts).toEqual([]);
    expect(await enviarPorGclick(admin, { competencia: '2026-11', teste: false })).toMatchObject({ enviados: 1, erros: 0 });
    expect(posts).toEqual([{ idAtividade: '4.19', competencia: '202611', inscricao: '11222333000181', usuario: 'gclickbot', sistema: 'SIS9' }]);
    expect(await enviarPorGclick(admin, { competencia: '2026-11', teste: false })).toMatchObject({ enviados: 0 });
    expect(posts).toHaveLength(1);
    const p = await previaSolicitacao(admin, '2026-11');
    expect(p.porEmail.map((x) => x.envio?.status)).toEqual(['ok', 'ok']);
    expect(p.porEmail[0].envio?.detalhe).toMatch(/já estava/);
  });
  it('e-mail: erro do G-Click fica registrado e pode ser tentado de novo', async () => {
    await salvarConfigSolicitacao(admin, { sistema: 'X', usuario: 'robo', tarefa: NOME, mensagem: '' });
    const f = fetch as unknown as ReturnType<typeof vi.fn>; const orig = f.getMockImplementation()!;
    f.mockImplementation(async (url: string, init?: RequestInit) => url.endsWith('/atividades/resposta') ? resp(200, '{"status":"erro","msg":"Sistema X não encontrado"}') : orig(url, init));
    const r = await enviarPorGclick(admin, { competencia: '2026-11', teste: false });
    expect(r).toMatchObject({ enviados: 1, erros: 1 }); expect(r.primeiroErro).toMatch(/Padaria A: G-Click: Sistema X não encontrado/);
    f.mockImplementation(orig);
    expect(await enviarPorGclick(admin, { competencia: '2026-11', teste: false })).toMatchObject({ enviados: 1, erros: 0 });
    expect(posts.at(-1)).toMatchObject({ usuario: 'robo', sistema: 'X' });
  });
  it('WhatsApp: mensagem padrão com nome do contato, competência e vencimento; erro registrado; não repete', async () => {
    const r = await enviarPorWhatsapp(admin, { competencia: '2026-11', teste: false });
    expect(r).toMatchObject({ enviados: 1, erros: 1 }); expect(r.primeiroErro).toMatch(/Bar F: número recusado/);
    expect(enviados).toHaveLength(1); expect(enviados[0].numero).toBe('5551988881111');
    expect(enviados[0].texto).toMatch(/^Olá!\n\nSolicito os documentos/); expect(enviados[0].texto).toContain('referente à competência NOV/2026.');
    expect(enviados[0].texto).toContain('• Extrato da Cobrança bancária.'); expect(enviados[0].texto).toMatch(/Atenciosamente,\nContvoo Contabilidade$/);
    expect(enviados[0].texto).not.toMatch(/\{\w+\}/);
    await enviarPorWhatsapp(admin, { competencia: '2026-11', teste: false });
    expect(enviados.filter((e) => e.numero === '5551988881111')).toHaveLength(1);
    expect(posts.map((x) => [x.idAtividade, x.resposta, 'sistema' in x])).toEqual([['4.28', 'N', false], ['4.29', undefined, false]]); // X e ✔ mesmo sem código
  });
  it('configuração: texto padrão não fica gravado; personalizado sim; só escritório', async () => {
    await salvarConfigSolicitacao(admin, { sistema: ' S1 ', usuario: '', tarefa: NOME, mensagem: 'Oi {nome}, mande {mes}.' });
    expect(await lerConfigSolicitacao()).toMatchObject({ sistema: 'S1', usuario: 'gclickbot', mensagem: 'Oi {nome}, mande {mes}.', mensagemPersonalizada: true });
    await salvarConfigSolicitacao(admin, { sistema: '', usuario: '', tarefa: NOME, mensagem: 'x'.repeat(3500) }); // texto longo como o padrão cabe
    await expect(salvarConfigSolicitacao(admin, { sistema: '', usuario: '', tarefa: NOME, mensagem: 'x'.repeat(4001) })).rejects.toThrow(/muito longa/);
    await expect(previaSolicitacao({ id: admin.id, papel: 'cliente' }, '2026-11')).rejects.toMatchObject({ code: 'proibido' });
  });
  it('envio automático: só no dia/hora (Brasília), competência anterior, uma vez; desligado não envia', async () => {
    // 04/12/2026 08h de Brasília = 11h UTC
    const em = (dia: number, horaBr: number) => new Date(Date.UTC(2026, 11, dia, horaBr + 3, 10));
    expect(await executarAgenda(em(4, 9))).toEqual({ rodou: false, motivo: 'desligado' });
    await salvarConfigSolicitacao(admin, { sistema: 'SIS9', usuario: '', tarefa: NOME, mensagem: '' });
    await expect(salvarAgenda(admin, { ativo: true, dia: 4, hora: 8, email: false, whatsapp: false })).rejects.toThrow(/canal/);
    await salvarAgenda(admin, { ativo: true, dia: 4, hora: 8, email: true, whatsapp: true });
    const { agenda } = await lerAgenda();
    expect(proximoEnvio(agenda, null, em(1, 10))).toEqual({ data: '04/12/2026', hora: 8, competencia: '2026-11', atrasado: false });
    expect(proximoEnvio(agenda, null, em(20, 10))).toMatchObject({ data: '04/01/2027', competencia: '2026-12' });
    expect(await executarAgenda(em(4, 7))).toMatchObject({ rodou: false, motivo: 'fora do dia/hora' });
    expect(await executarAgenda(em(3, 15))).toMatchObject({ rodou: false });
    const r = await executarAgenda(em(4, 8));
    expect(r).toMatchObject({ rodou: true, competencia: '2026-11' });
    expect((r as { resumo: string }).resumo).toMatch(/E-mail pelo G-Click: 2 enviado\(s\).*WhatsApp: 1 enviado\(s\), 1 com X\/✔ no G-Click, 1 com erro/);
    expect(posts).toHaveLength(3); expect(enviados).toHaveLength(1);
    expect(await executarAgenda(em(4, 9))).toEqual({ rodou: false, motivo: 'já rodou nesta competência' });
    expect(await executarAgenda(em(5, 9))).toEqual({ rodou: false, motivo: 'já rodou nesta competência' });
    expect(posts).toHaveLength(3); expect(enviados).toHaveLength(1);
    expect((await lerAgenda()).ultima).toMatchObject({ competencia: '2026-11' });
    expect(proximoEnvio(agenda, (await lerAgenda()).ultima, em(4, 10))).toMatchObject({ data: '04/01/2027' });
  });
  it('envio automático: atrasado (site fora do ar no dia) roda até 2 dias depois, não no 3º', async () => {
    await salvarAgenda(admin, { ativo: true, dia: 4, hora: 8, email: false, whatsapp: true });
    expect(await executarAgenda(new Date(Date.UTC(2026, 11, 7, 12)))).toMatchObject({ rodou: false, motivo: 'fora do dia/hora' });
    expect(await executarAgenda(new Date(Date.UTC(2026, 11, 6, 12)))).toMatchObject({ rodou: true, competencia: '2026-11' });
  });
  it('sem e-mail: depois do WhatsApp, X em "Enviar para o cliente" (com o motivo) e ✔ no checklist, nessa ordem; confere no G-Click', async () => {
    await salvarConfigSolicitacao(admin, { sistema: 'SIS9', usuario: '', tarefa: NOME, motivoSemEmail: '', mensagem: '' });
    const r = await enviarPorWhatsapp(admin, { competencia: '2026-11', teste: false });
    expect(r).toMatchObject({ enviados: 1, marcados: 1, erros: 1 }); // Bar F: WhatsApp recusado => não marca no G-Click
    expect(posts).toEqual([
      { idAtividade: '4.28', competencia: '202611', inscricao: '45723174000110', usuario: 'gclickbot', sistema: 'SIS9', resposta: 'N', observacao: 'Empresa não tem e-mail cadastrado' },
      { idAtividade: '4.29', competencia: '202611', inscricao: '45723174000110', usuario: 'gclickbot', sistema: 'SIS9' },
    ]);
    expect(estado['4.2']).toEqual({ c: 'S', e: 'N' }); expect(estado['4.7']).toBeUndefined();
    const p = await previaSolicitacao(admin, '2026-11');
    expect(p.porWhatsapp.find((x) => x.empresa === 'Oficina B')).toMatchObject({ envio: { status: 'ok' }, gclick: { status: 'ok' } });
    // 2º clique: nada de novo para a Oficina B
    await enviarPorWhatsapp(admin, { competencia: '2026-11', teste: false });
    expect(posts).toHaveLength(2); expect(enviados).toHaveLength(1);
  });
  it('sem e-mail: se o G-Click não registrar o X pela API, para (sem ✔) e avisa para marcar à mão; WhatsApp não é reenviado', async () => {
    await salvarConfigSolicitacao(admin, { sistema: 'SIS9', usuario: '', tarefa: NOME, mensagem: '' });
    ignorarN = true;
    const r = await enviarPorWhatsapp(admin, { competencia: '2026-11', teste: false });
    expect(r).toMatchObject({ enviados: 1, marcados: 0, erros: 2 });
    expect(r.primeiroErro).toMatch(/Bar F: número recusado/);
    expect(posts.map((x) => x.idAtividade)).toEqual(['4.28']); // Oficina B: tentou o X e parou antes do ✔
    const p = await previaSolicitacao(admin, '2026-11'); const of = p.porWhatsapp.find((x) => x.empresa === 'Oficina B')!;
    expect(of.envio?.status).toBe('ok'); expect(of.gclick).toMatchObject({ status: 'erro' }); expect(of.gclick?.detalhe).toMatch(/não registrou o X.*ficou "S".*à mão/);
    ignorarN = false; await enviarPorWhatsapp(admin, { competencia: '2026-11', teste: false });
    expect(enviados.filter((e) => e.numero === '5551988881111')).toHaveLength(1); // WhatsApp não repete; só tenta o G-Click de novo
    expect((await previaSolicitacao(admin, '2026-11')).porWhatsapp.find((x) => x.empresa === 'Oficina B')!.gclick?.detalhe).toMatch(/está como "S".*troque para X à mão/);
  });
});
