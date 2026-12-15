-- Chat Bot do escritório: pergunta em português sobre as conversas do Digisac e o Claude responde (só leitura).
-- Uma linha por pergunta respondida: limite por usuário, custo e rastro de quem consultou o quê (LGPD).
-- Guarda a pergunta; NÃO guarda a resposta nem o texto das conversas.
CREATE TABLE chatbot_uso (
  id bigserial PRIMARY KEY,
  usuario_id uuid NOT NULL REFERENCES usuarios(id),
  pergunta text NOT NULL,
  rodadas integer NOT NULL DEFAULT 1,
  modelo text NOT NULL,
  entrada integer NOT NULL DEFAULT 0,
  saida integer NOT NULL DEFAULT 0,
  cache_leitura integer NOT NULL DEFAULT 0,
  cache_escrita integer NOT NULL DEFAULT 0,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chatbot_uso_usuario_idx ON chatbot_uso (usuario_id, criado_em);
