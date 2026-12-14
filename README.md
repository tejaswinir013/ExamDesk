# ExamDesk – Online Examination Platform

## About the Project

ExamDesk is a web-based online examination platform designed to simplify the process of conducting and managing examinations. It provides separate interfaces for students and teachers, allowing teachers to create and manage examinations while students can access and attempt available exams.

The platform supports timed examinations, automatic submission, score evaluation, and controlled access to answer keys and explanations. Students can view their scores immediately after submission, while correct answers and explanations are made available only after the examination deadline.

## Features

### Teacher
- Teacher registration and login.
- Create and manage examinations.
- Add questions, options, correct answers, and explanations.
- Configure examination duration and deadlines.

### Student
- Student registration and login.
- View and access available examinations.
- Attempt timed examinations.
- View scores after submitting an examination.
- Access correct answers and explanations after the examination deadline.

### Examination System
- Automatic submission when the examination time expires.
- Answer saving and submission handling.
- Automated score evaluation.
- Controlled release of correct answers and explanations.
- Role-based access for students and teachers.

## Tech Stack

| Category | Technologies |
|---|---|
| Frontend | HTML, CSS, JavaScript |
| Backend | Node.js, Express.js |
| Programming Language | TypeScript |
| Database | PostgreSQL |
| ORM | Prisma |
| Authentication & Sessions | Express Session |
| Database Hosting | Neon |
| Deployment | Render |

## Project Structure

```text
ExamDesk/
│
├── server/
│   │
│   ├── prisma/
│   │   ├── migrations/
│   │   └── schema.prisma
│   │
│   ├── public/
│   │   ├── index.html
│   │   ├── login.html
│   │   ├── student.html
│   │   ├── teacher.html
│   │   ├── exam.html
│   │   ├── review.html
│   │   └── style.css
│   │
│   ├── src/
│   │   ├── db/
│   │   ├── middleware/
│   │   ├── routes/
│   │   ├── services/
│   │   ├── types/
│   │   ├── utils/
│   │   ├── worker/
│   │   ├── app.ts
│   │   └── index.ts
│   │
│   ├── tests/
│   ├── .gitignore
│   ├── package.json
│   ├── package-lock.json
│   ├── tsconfig.json
│   └── vitest.config.ts
│
└── .gitignore
```

## Live Demo

**[ExamDesk – Online Examination Platform](https://examdesk-2jpo.onrender.com/)**

---

