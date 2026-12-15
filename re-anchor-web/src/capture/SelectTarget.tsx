export function TargetExample() {
  return (
    <svg className="capture-example" viewBox="0 0 212 96" fill="none" aria-hidden="true">
      <rect x="15" y="9" width="180" height="74" rx="9" fill="#fff" stroke="#C5D7F6" />
      <path d="M15 24H195" stroke="#D8E5FA" />
      {[25, 32, 39].map((x) => (
        <circle key={x} cx={x} cy="16.5" r="1.6" fill="#BDCCE8" />
      ))}
      {[33, 58].map((y, i) => (
        <g key={y}>
          <rect x="26" y={y} width="16" height="16" rx="4" fill="#E2EBFB" />
          <rect x="48" y={y + 2} width={i ? 58 : 75} height="4" rx="2" fill="#C4D4EE" />
          <rect x="48" y={y + 10} width={i ? 38 : 46} height="3" rx="1.5" fill="#E3EBF9" />
          <rect x="145" y={y} width="38" height="16" rx="4" fill={i ? '#275BE6' : '#E2EBFB'} />
          <path
            d={`M156 ${y + 8}h16`}
            stroke={i ? '#fff' : '#ABC1E9'}
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </g>
      ))}
      <rect
        x="140.5"
        y="53.5"
        width="47"
        height="25"
        rx="6"
        stroke="#275BE6"
        strokeWidth="1.5"
        strokeDasharray="3 2"
      />
      <path
        d="M173 68L180 91L184 82L193 78Z"
        fill="#152E65"
        stroke="white"
        strokeWidth="2"
        strokeLinejoin="round"
      />
    </svg>
  )
}
