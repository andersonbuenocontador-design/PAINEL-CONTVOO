-- Contvoo AI com o Claude (API da Anthropic): sugere a categoria dos lançamentos que o histórico e as regras não reconheceram.
-- A sugestão da IA fica com origem 'ia' e confiança média/baixa (nunca 'A': o cliente sempre confirma).
ALTER TABLE movimentacoes DROP CONSTRAINT movimentacoes_origem_check;
ALTER TABLE movimentacoes ADD CONSTRAINT movimentacoes_origem_check CHECK (origem IN ('regra','historico','manual','ia'));
-- ia_em: quando o lançamento foi reservado para a IA (evita mandar duas vezes); ia_ok: a IA já analisou (com ou sem sugestão).
-- Reserva sem ia_ok há mais de 10 minutos (o servidor caiu no meio) pode ser tentada de novo.
ALTER TABLE movimentacoes
  ADD COLUMN ia_em timestamptz,
  ADD COLUMN ia_ok boolean NOT NULL DEFAULT false;
CREATE INDEX mov_ia_pend_idx ON movimentacoes (empresa_id, competencia) WHERE NOT revisado AND conta_codigo IS NULL AND NOT ia_ok;

-- Uso da IA (para o escritório acompanhar quantos lançamentos foram analisados e o custo aproximado). Sem texto dos lançamentos.
CREATE TABLE ia_uso (
  id bigserial PRIMARY KEY,
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  competencia char(7) NOT NULL,
  usuario_id uuid REFERENCES usuarios(id),
  modelo text NOT NULL,
  linhas integer NOT NULL,
  sugeridas integer NOT NULL,
  entrada integer NOT NULL DEFAULT 0,
  saida integer NOT NULL DEFAULT 0,
  cache_leitura integer NOT NULL DEFAULT 0,
  cache_escrita integer NOT NULL DEFAULT 0,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ia_uso_criado_idx ON ia_uso (criado_em);
