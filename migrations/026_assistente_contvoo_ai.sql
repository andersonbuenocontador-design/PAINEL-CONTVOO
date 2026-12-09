-- Assistente de chat do Contvoo AI no painel do cliente (Claude). Uma linha por pergunta respondida: limite de uso por usuário e custo.
-- Não guarda o texto das conversas.
CREATE TABLE assistente_uso (
  id bigserial PRIMARY KEY,
  usuario_id uuid NOT NULL REFERENCES usuarios(id),
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  modelo text NOT NULL,
  entrada integer NOT NULL DEFAULT 0,
  saida integer NOT NULL DEFAULT 0,
  cache_leitura integer NOT NULL DEFAULT 0,
  cache_escrita integer NOT NULL DEFAULT 0,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assistente_uso_usuario_idx ON assistente_uso (usuario_id, criado_em);
