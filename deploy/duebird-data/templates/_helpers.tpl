{{- define "duebird-data.env" -}}
{{- $e := .Values.environment -}}
{{- if not (or (eq $e "staging") (eq $e "prod")) -}}
{{- fail "environment must be 'staging' or 'prod'" -}}
{{- end -}}
{{- $e -}}
{{- end -}}

{{/* Refuse an image that isn't pinned: a digest, or a tag the registry resolves (T-CICD-13). */}}
{{- define "duebird-data.image" -}}
{{- if not (regexMatch "^[^@]+(@sha256:[0-9a-f]{64}|:[0-9A-Za-z][0-9A-Za-z._-]*)$" .) -}}
{{- fail (printf "image %q must be pinned as name@sha256:... or name:tag (T-CICD-13)" .) -}}
{{- end -}}
{{- . -}}
{{- end -}}

{{- define "duebird-data.containerSecurity" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities: { drop: ["ALL"] }
{{- end -}}

{{/* The same, for a key the secret may not have. */}}
{{- define "duebird-data.optionalSecretEnv" -}}
- name: {{ index . 0 }}
  valueFrom: { secretKeyRef: { name: duebird-app, key: {{ index . 1 }}, optional: true } }
{{- end -}}

{{/* One environment variable from the duebird-app secret:
     (list "ENV_NAME" "secret-key") */}}
{{- define "duebird-data.secretEnv" -}}
- name: {{ index . 0 }}
  valueFrom: { secretKeyRef: { name: duebird-app, key: {{ index . 1 }} } }
{{- end -}}
